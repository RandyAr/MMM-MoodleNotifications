Module.register("MMM-MoodleNotifications", {
	defaults: {
		moodleUrl: "",
		students: [],
		updateIntervalMs: 600000,
		showCoursesWithZero: true,
		maxCoursesPerStudent: 10,
		showLastUpdate: true,
		animateChanges: true,
		displayMode: "notifications" // "notifications" | "completion" | "both"
	},

	// Internal state
	notificationData: null,
	previousCounts: {},
	loaded: false,
	error: null,

	getStyles: function () {
		return ["MMM-MoodleNotifications.css"];
	},

	start: function () {
		Log.info("[MMM-MoodleNotifications] Starting module.");

		if (!this.validateConfig()) {
			return;
		}

		this.requestData();
		this.scheduleUpdate();
	},

	validateConfig: function () {
		if (!this.config.moodleUrl) {
			this.error = "Missing moodleUrl in config.";
			Log.error("[MMM-MoodleNotifications] " + this.error);
			return false;
		}
		if (
			!this.config.students ||
			!Array.isArray(this.config.students) ||
			this.config.students.length === 0
		) {
			this.error = "Missing or empty students array in config.";
			Log.error("[MMM-MoodleNotifications] " + this.error);
			return false;
		}
		for (const student of this.config.students) {
			if (!student.name || !student.token || !student.userId) {
				this.error = "Invalid student config: each student needs name, token, and userId.";
				Log.error("[MMM-MoodleNotifications] " + this.error);
				return false;
			}
		}
		// Validate displayMode
		const validModes = ["notifications", "completion", "both"];
		if (!validModes.includes(this.config.displayMode)) {
			this.config.displayMode = "notifications";
		}
		// Enforce minimum update interval
		if (this.config.updateIntervalMs < 60000) {
			this.config.updateIntervalMs = 60000;
		}
		return true;
	},

	requestData: function () {
		this.sendSocketNotification("FETCH_NOTIFICATIONS", this.config);
	},

	scheduleUpdate: function () {
		setInterval(() => {
			this.requestData();
		}, this.config.updateIntervalMs);
	},

	socketNotificationReceived: function (notification, payload) {
		if (notification === "NOTIFICATION_DATA") {
			this.processData(payload);
		}
	},

	processData: function (data) {
		// Track previous counts for animation
		if (this.config.animateChanges && this.notificationData) {
			this.storePreviousCounts();
		}

		this.notificationData = data;
		this.loaded = true;
		this.error = null;
		this.updateDom(300);
	},

	storePreviousCounts: function () {
		this.previousCounts = {};
		if (!this.notificationData || !this.notificationData.students) return;

		for (const student of this.notificationData.students) {
			if (!student.courses) continue;
			for (const course of student.courses) {
				const key = student.name + "_" + course.id;
				this.previousCounts[key] = {
					unread: course.unread,
					incomplete: course.incomplete
				};
			}
		}
	},

	hasCountChanged: function (studentName, course) {
		const key = studentName + "_" + course.id;
		if (!(key in this.previousCounts)) return false;
		const prev = this.previousCounts[key];
		return prev.unread !== course.unread || prev.incomplete !== course.incomplete;
	},

	// Returns the total "active" count for a student based on displayMode
	getStudentTotal: function (student) {
		const mode = this.config.displayMode;
		if (mode === "notifications") return student.totalUnread;
		if (mode === "completion") return student.totalIncomplete;
		return student.totalUnread + student.totalIncomplete;
	},

	// Returns true if a course has anything pending based on displayMode
	courseHasPending: function (course) {
		const mode = this.config.displayMode;
		if (mode === "notifications") return course.unread > 0;
		if (mode === "completion") return course.incomplete > 0;
		return course.unread > 0 || course.incomplete > 0;
	},

	getDom: function () {
		const wrapper = document.createElement("div");
		wrapper.className = "mmm-moodle";

		// Error state
		if (this.error) {
			const errorEl = document.createElement("div");
			errorEl.className = "error";
			errorEl.textContent = this.error;
			wrapper.appendChild(errorEl);
			return wrapper;
		}

		// Loading state
		if (!this.loaded) {
			const loading = document.createElement("div");
			loading.className = "loading";
			loading.textContent = "Cargando\u2026";
			wrapper.appendChild(loading);
			return wrapper;
		}

		const data = this.notificationData;

		if (!data || !data.students || data.students.length === 0) {
			const empty = document.createElement("div");
			empty.className = "loading";
			empty.textContent = "Sin datos";
			wrapper.appendChild(empty);
			return wrapper;
		}

		// Render each student
		for (const student of data.students) {
			const studentDiv = this.renderStudent(student);
			wrapper.appendChild(studentDiv);
		}

		// Last update timestamp
		if (this.config.showLastUpdate && data.timestamp) {
			const updateDiv = document.createElement("div");
			updateDiv.className = "last-update";
			const date = new Date(data.timestamp);
			const hours = String(date.getHours()).padStart(2, "0");
			const minutes = String(date.getMinutes()).padStart(2, "0");
			updateDiv.textContent = hours + ":" + minutes;
			wrapper.appendChild(updateDiv);
		}

		return wrapper;
	},

	renderStudent: function (student) {
		const studentDiv = document.createElement("div");
		studentDiv.className = "student";

		// Student name header
		const nameDiv = document.createElement("div");
		nameDiv.className = "student-name";
		nameDiv.textContent = student.name;

		const total = this.getStudentTotal(student);
		if (total > 0) {
			const totalSpan = document.createElement("span");
			totalSpan.className = "student-total";
			totalSpan.textContent = "(" + total + ")";
			nameDiv.appendChild(totalSpan);
		}

		studentDiv.appendChild(nameDiv);

		// Error for this student
		if (student.error) {
			const errorDiv = document.createElement("div");
			errorDiv.className = "error";
			errorDiv.textContent = student.error;
			studentDiv.appendChild(errorDiv);
			return studentDiv;
		}

		// No courses
		if (!student.courses || student.courses.length === 0) {
			const noCourses = document.createElement("div");
			noCourses.className = "all-read";
			noCourses.textContent = "Sin cursos";
			studentDiv.appendChild(noCourses);
			return studentDiv;
		}

		// All done shortcut
		if (total === 0) {
			const allRead = document.createElement("div");
			allRead.className = "all-read";
			allRead.textContent = "\u2713 Todo al d\u00eda";
			studentDiv.appendChild(allRead);
			return studentDiv;
		}

		// Render courses
		for (const course of student.courses) {
			const hasPending = this.courseHasPending(course);

			if (!this.config.showCoursesWithZero && !hasPending) {
				continue;
			}

			const courseDiv = document.createElement("div");
			courseDiv.className = "course";

			// Check if count changed for animation
			if (
				this.config.animateChanges &&
				this.hasCountChanged(student.name, course)
			) {
				courseDiv.classList.add("highlight");
			}

			const nameSpan = document.createElement("span");
			nameSpan.className = "course-name";
			nameSpan.textContent = course.name;
			courseDiv.appendChild(nameSpan);

			this.renderCourseCount(courseDiv, course);
			studentDiv.appendChild(courseDiv);
		}

		return studentDiv;
	},

	renderCourseCount: function (courseDiv, course) {
		const mode = this.config.displayMode;

		if (mode === "notifications") {
			this.appendCountBadge(courseDiv, course.unread, null);
		} else if (mode === "completion") {
			this.appendCompletionBadge(courseDiv, course.incomplete);
		} else {
			// "both" mode — show side by side
			this.appendBothBadges(courseDiv, course.unread, course.incomplete);
		}
	},

	appendCountBadge: function (courseDiv, unread) {
		const countSpan = document.createElement("span");
		if (unread > 0) {
			countSpan.className = "course-count unread";
			countSpan.textContent = unread;
		} else {
			countSpan.className = "course-count read";
			countSpan.textContent = "\u2713";
		}
		courseDiv.appendChild(countSpan);
	},

	appendCompletionBadge: function (courseDiv, incomplete) {
		const countSpan = document.createElement("span");
		if (incomplete > 0) {
			countSpan.className = "course-count incomplete";
			countSpan.textContent = incomplete + " pendiente" + (incomplete !== 1 ? "s" : "");
		} else {
			countSpan.className = "course-count read";
			countSpan.textContent = "\u2713";
		}
		courseDiv.appendChild(countSpan);
	},

	appendBothBadges: function (courseDiv, unread, incomplete) {
		const container = document.createElement("span");
		container.className = "course-counts-both";

		if (unread === 0 && incomplete === 0) {
			const check = document.createElement("span");
			check.className = "course-count read";
			check.textContent = "\u2713";
			courseDiv.appendChild(check);
			return;
		}

		if (unread > 0) {
			const badge = document.createElement("span");
			badge.className = "course-count unread";
			badge.textContent = unread + "\uD83D\uDD14";
			container.appendChild(badge);
		}

		if (incomplete > 0) {
			const badge = document.createElement("span");
			badge.className = "course-count incomplete";
			badge.textContent = incomplete + "\uD83D\uDCCB";
			container.appendChild(badge);
		}

		courseDiv.appendChild(container);
	}
});
