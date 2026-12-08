const NodeHelper = require("node_helper");
const https = require("https");
const http = require("http");
const url = require("url");

module.exports = NodeHelper.create({
	name: "MMM-MoodleNotifications",

	// Cache for course lists per student (keyed by userId)
	courseCache: {},
	courseCacheTimestamp: 0,
	courseCacheMaxAge: 3600000, // 1 hour

	// core_enrol_get_users_courses and the completion endpoint can take well
	// over 15s on a loaded Moodle or a flaky connection, so allow plenty of
	// time and retry once before giving up on a student.
	requestTimeoutMs: 30000,
	maxRetries: 1,
	retryDelayMs: 2000,

	start: function () {
		console.log("[MMM-MoodleNotifications] Node helper started.");
	},

	socketNotificationReceived: function (notification, payload) {
		if (notification === "FETCH_NOTIFICATIONS") {
			this.fetchAllStudents(payload);
		}
	},

	fetchAllStudents: async function (config) {
		const results = [];

		for (const student of config.students) {
			try {
				const data = await this.fetchStudentData(
					config.moodleUrl,
					student,
					config.maxCoursesPerStudent,
					config.displayMode
				);
				results.push(data);
			} catch (err) {
				console.error(
					`[MMM-MoodleNotifications] Error fetching data for ${student.name}:`,
					err.message
				);
				results.push({
					name: student.name,
					error: err.message,
					courses: [],
					totalUnread: 0,
					totalIncomplete: 0
				});
			}
		}

		this.sendSocketNotification("NOTIFICATION_DATA", {
			students: results,
			timestamp: new Date().toISOString()
		});
	},

	fetchStudentData: async function (moodleUrl, student, maxCourses, displayMode) {
		// Get courses (from cache or API)
		const courses = await this.getCourses(moodleUrl, student);

		const needsNotifications = displayMode === "notifications" || displayMode === "both";
		const needsCompletion = displayMode === "completion" || displayMode === "both";

		// Get unread notifications per course
		let unreadByCourse = {};
		if (needsNotifications) {
			const notifications = await this.getNotifications(moodleUrl, student);
			unreadByCourse = this.mapNotificationsToCourses(notifications, courses);
		}

		// Get incomplete activities per course
		let incompleteByCourse = {};
		if (needsCompletion) {
			incompleteByCourse = await this.getCompletionForAllCourses(
				moodleUrl,
				student,
				courses
			);
		}

		// Build course list
		const courseList = courses.slice(0, maxCourses).map((course) => ({
			id: course.id,
			name: course.fullname || course.shortname,
			unread: unreadByCourse[course.id] || 0,
			incomplete: incompleteByCourse[course.id] || 0
		}));

		// Add "General" bucket if there are unmapped notifications
		if (needsNotifications && unreadByCourse["general"] > 0) {
			courseList.push({
				id: "general",
				name: "General",
				unread: unreadByCourse["general"],
				incomplete: 0
			});
		}

		const totalUnread = courseList.reduce((sum, c) => sum + c.unread, 0);
		const totalIncomplete = courseList.reduce((sum, c) => sum + c.incomplete, 0);

		return {
			name: student.name,
			courses: courseList,
			totalUnread: totalUnread,
			totalIncomplete: totalIncomplete,
			error: null
		};
	},

	getCourses: async function (moodleUrl, student) {
		const cacheKey = student.userId;
		const now = Date.now();

		// Return cached courses if still fresh
		if (
			this.courseCache[cacheKey] &&
			now - this.courseCacheTimestamp < this.courseCacheMaxAge
		) {
			return this.courseCache[cacheKey];
		}

		const params = new URLSearchParams({
			wstoken: student.token,
			wsfunction: "core_enrol_get_users_courses",
			moodlewsrestformat: "json",
			userid: student.userId
		});

		let data;
		try {
			data = await this.moodleApiCallWithRetry(moodleUrl, params);
		} catch (err) {
			// Fall back to a stale cached course list rather than losing the
			// whole student to a transient network error.
			if (this.courseCache[cacheKey]) {
				console.log(
					`[MMM-MoodleNotifications] ${err.message} — using cached course list for ${student.name}`
				);
				return this.courseCache[cacheKey];
			}
			throw err;
		}

		if (data.exception) {
			throw new Error(data.message || "Failed to fetch courses");
		}

		if (!Array.isArray(data)) {
			throw new Error("Unexpected response format for courses");
		}

		this.courseCache[cacheKey] = data;
		this.courseCacheTimestamp = now;

		return data;
	},

	getNotifications: async function (moodleUrl, student) {
		const params = new URLSearchParams({
			wstoken: student.token,
			wsfunction: "message_popup_get_popup_notifications",
			moodlewsrestformat: "json",
			useridto: student.userId,
			newestfirst: 1,
			limit: 50,
			offset: 0
		});

		const data = await this.moodleApiCallWithRetry(moodleUrl, params);

		if (data.exception) {
			throw new Error(data.message || "Failed to fetch notifications");
		}

		// Filter to unread only
		const notifications = data.notifications || [];
		return notifications.filter((n) => !n.read);
	},

	getCompletionForAllCourses: async function (moodleUrl, student, courses) {
		const incompleteByCourse = {};

		for (const course of courses) {
			try {
				const count = await this.getCompletionStatus(
					moodleUrl,
					student,
					course.id
				);
				incompleteByCourse[course.id] = count;
			} catch (err) {
				console.error(
					`[MMM-MoodleNotifications] Error fetching completion for course ${course.id} (${student.name}):`,
					err.message
				);
				// Skip this course on error rather than failing the whole student
				incompleteByCourse[course.id] = 0;
			}
		}

		return incompleteByCourse;
	},

	getCompletionStatus: async function (moodleUrl, student, courseId) {
		const params = new URLSearchParams({
			wstoken: student.token,
			wsfunction: "core_completion_get_activities_completion_status",
			moodlewsrestformat: "json",
			courseid: courseId,
			userid: student.userId
		});

		const data = await this.moodleApiCallWithRetry(moodleUrl, params);

		if (data.exception) {
			// Completion tracking may not be enabled for this course
			if (data.errorcode === "nocompletiontrackingenabled") {
				return 0;
			}
			throw new Error(data.message || "Failed to fetch completion status");
		}

		const statuses = data.statuses || [];
		// Count activities where tracking is enabled (1) and state is incomplete (0)
		return statuses.filter((s) => s.tracking === 1 && s.state === 0).length;
	},

	mapNotificationsToCourses: function (notifications, courses) {
		const counts = { general: 0 };
		const courseIds = new Set(courses.map((c) => c.id));

		for (const notification of notifications) {
			let courseId = this.extractCourseId(notification);

			if (courseId && courseIds.has(courseId)) {
				counts[courseId] = (counts[courseId] || 0) + 1;
			} else {
				counts["general"] = (counts["general"] || 0) + 1;
			}
		}

		return counts;
	},

	extractCourseId: function (notification) {
		// Primary: try customdata JSON
		if (notification.customdata) {
			try {
				const custom =
					typeof notification.customdata === "string"
						? JSON.parse(notification.customdata)
						: notification.customdata;
				if (custom.courseid) {
					return parseInt(custom.courseid, 10);
				}
			} catch (e) {
				// customdata wasn't valid JSON, continue to fallback
			}
		}

		// Secondary: parse contexturl for course ID
		if (notification.contexturl) {
			const contextUrl = notification.contexturl;

			// Direct course URL: /course/view.php?id=123
			let match = contextUrl.match(/\/course\/view\.php\?id=(\d+)/);
			if (match) {
				return parseInt(match[1], 10);
			}

			// Module URLs often have course context in parameters
			match = contextUrl.match(/[?&]course=(\d+)/);
			if (match) {
				return parseInt(match[1], 10);
			}
		}

		// Fallback: cannot determine course
		return null;
	},

	moodleApiCallWithRetry: async function (moodleUrl, params) {
		let lastError;

		for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
			try {
				return await this.moodleApiCall(moodleUrl, params);
			} catch (err) {
				lastError = err;
				if (attempt < this.maxRetries) {
					console.log(
						`[MMM-MoodleNotifications] ${err.message} — retrying in ${this.retryDelayMs}ms`
					);
					await this.delay(this.retryDelayMs);
				}
			}
		}

		throw lastError;
	},

	delay: function (ms) {
		return new Promise((resolve) => setTimeout(resolve, ms));
	},

	moodleApiCall: function (moodleUrl, params) {
		return new Promise((resolve, reject) => {
			const requestUrl = `${moodleUrl}/webservice/rest/server.php?${params.toString()}`;
			const parsed = url.parse(requestUrl);
			const transport = parsed.protocol === "https:" ? https : http;

			const req = transport.get(requestUrl, (res) => {
				let data = "";

				res.on("data", (chunk) => {
					data += chunk;
				});

				res.on("end", () => {
					try {
						resolve(JSON.parse(data));
					} catch (e) {
						reject(new Error("Invalid JSON response from Moodle"));
					}
				});
			});

			req.on("error", (err) => {
				reject(new Error(`Network error: ${err.message}`));
			});

			req.setTimeout(this.requestTimeoutMs, () => {
				req.destroy();
				reject(new Error("Request timeout"));
			});
		});
	}
});
