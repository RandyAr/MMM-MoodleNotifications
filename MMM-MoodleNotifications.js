Module.register("MMM-MoodleNotifications", {
	defaults: {
		moodleUrl: "",
		students: [],
		updateIntervalMs: 600000,
		showCoursesWithZero: true,
		maxCoursesPerStudent: 10,
		showLastUpdate: true,
		animateChanges: true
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
				this.error = `Invalid student config: each student needs name, token, and userId.`;
				Log.error("[MMM-MoodleNotifications] " + this.error);
				return false;
			}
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
				this.previousCounts[key] = course.unread;
			}
		}
	},

	hasCountChanged: function (studentName, courseId, currentUnread) {
		const key = studentName + "_" + courseId;
		return (
			key in this.previousCounts &&
			this.previousCounts[key] !== currentUnread
		);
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

		if (student.totalUnread > 0) {
			const totalSpan = document.createElement("span");
			totalSpan.className = "student-total";
			totalSpan.textContent = "(" + student.totalUnread + ")";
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

		// All read shortcut
		if (student.totalUnread === 0) {
			const allRead = document.createElement("div");
			allRead.className = "all-read";
			allRead.textContent = "\u2713 Todo al d\u00eda";
			studentDiv.appendChild(allRead);
			return studentDiv;
		}

		// Render courses
		for (const course of student.courses) {
			if (!this.config.showCoursesWithZero && course.unread === 0) {
				continue;
			}

			const courseDiv = document.createElement("div");
			courseDiv.className = "course";

			// Check if count changed for animation
			if (
				this.config.animateChanges &&
				this.hasCountChanged(student.name, course.id, course.unread)
			) {
				courseDiv.classList.add("highlight");
			}

			const nameSpan = document.createElement("span");
			nameSpan.className = "course-name";
			nameSpan.textContent = course.name;

			const countSpan = document.createElement("span");
			if (course.unread > 0) {
				countSpan.className = "course-count unread";
				countSpan.textContent = course.unread;
			} else {
				countSpan.className = "course-count read";
				countSpan.textContent = "\u2713";
			}

			courseDiv.appendChild(nameSpan);
			courseDiv.appendChild(countSpan);
			studentDiv.appendChild(courseDiv);
		}

		return studentDiv;
	}
});
