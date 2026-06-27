/* ============================================================
   ATTENDANCE LEDGER — APPLICATION LOGIC
   Data model:
   state = {
     profile: { name, roll, branch },
     semesters: [
       { id, label, subjects: [
           { id, name, attended, total, threshold,
             createdAt, calendar: { "YYYY-MM-DD": "present"|"absent" } }
       ]}
     ],
     activeSemesterId, theme
   }
   ============================================================ */

const STORAGE_KEY = "attendanceLedger_v2";
const LEGACY_KEY = "subjects"; // old single-array format from v1

const App = (() => {

    let state = null;
    let attendanceChart = null;
    let calendarCursor = new Date(); // month being viewed
    let modalConfirmCallback = null;

    /* --------------------------------------------------------
       UTIL
    -------------------------------------------------------- */

    function uid() {
        return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    }

    function todayKey(d = new Date()) {
        return d.toISOString().slice(0, 10);
    }

    function clamp(n, min, max) {
        return Math.max(min, Math.min(max, n));
    }

    function escapeHtml(str) {
        return String(str)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    /* --------------------------------------------------------
       TOASTS
    -------------------------------------------------------- */

    function toast(message, type = "info") {
        const stack = document.getElementById("toastStack");
        const el = document.createElement("div");
        el.className = `toast ${type}`;
        const icon = type === "success" ? "✓" : type === "error" ? "✕" : "ℹ";
        el.innerHTML = `<span>${icon}</span><span>${escapeHtml(message)}</span>`;
        stack.appendChild(el);
        setTimeout(() => {
            el.classList.add("leaving");
            setTimeout(() => el.remove(), 220);
        }, 3200);
    }

    /* --------------------------------------------------------
       MODAL (replaces confirm()/prompt())
    -------------------------------------------------------- */

    function closeModal() {
        document.getElementById("modalOverlay").classList.remove("open");
        modalConfirmCallback = null;
    }

    function openConfirm(title, message, onConfirm, confirmLabel = "Confirm", danger = true) {
        const box = document.getElementById("modalBox");
        box.innerHTML = `
            <h3>${escapeHtml(title)}</h3>
            <p>${escapeHtml(message)}</p>
            <div class="modal-actions">
                <button class="ghost" id="modalCancelBtn">Cancel</button>
                <button class="${danger ? "danger" : ""}" id="modalConfirmBtn" style="${danger ? "background:transparent" : ""}">${escapeHtml(confirmLabel)}</button>
            </div>
        `;
        if (danger) {
            const cb = document.getElementById("modalConfirmBtn");
            cb.style.background = "var(--warn)";
            cb.style.color = "white";
            cb.style.border = "none";
        }
        document.getElementById("modalOverlay").classList.add("open");
        modalConfirmCallback = onConfirm;
        document.getElementById("modalCancelBtn").onclick = closeModal;
        document.getElementById("modalConfirmBtn").onclick = () => {
            const cb = modalConfirmCallback;
            closeModal();
            if (cb) cb();
        };
    }

    function openEditSubject(subject) {
        const box = document.getElementById("modalBox");
        box.innerHTML = `
            <h3>Edit ${escapeHtml(subject.name)}</h3>
            <div class="field" style="margin-bottom:12px;">
                <label class="field-label">Attended classes</label>
                <input type="number" id="editAttended" value="${subject.attended}" min="0">
            </div>
            <div class="field" style="margin-bottom:12px;">
                <label class="field-label">Total classes held</label>
                <input type="number" id="editTotal" value="${subject.total}" min="0">
            </div>
            <div class="field">
                <label class="field-label">Required % to be eligible</label>
                <input type="number" id="editThreshold" value="${subject.threshold}" min="0" max="100">
            </div>
            <span class="field-error show" id="editError" style="margin-top:10px;"></span>
            <div class="modal-actions">
                <button class="ghost" id="modalCancelBtn">Cancel</button>
                <button id="modalSaveBtn">Save Changes</button>
            </div>
        `;
        document.getElementById("modalOverlay").classList.add("open");
        document.getElementById("modalCancelBtn").onclick = closeModal;
        document.getElementById("modalSaveBtn").onclick = () => {
            const attended = parseInt(document.getElementById("editAttended").value);
            const total = parseInt(document.getElementById("editTotal").value);
            const threshold = parseInt(document.getElementById("editThreshold").value);
            const errEl = document.getElementById("editError");

            if (isNaN(attended) || isNaN(total) || total <= 0) {
                errEl.textContent = "Enter valid, non-empty numbers.";
                return;
            }
            if (attended > total) {
                errEl.textContent = "Attended can't exceed total classes.";
                return;
            }
            if (attended < 0) {
                errEl.textContent = "Attended can't be negative.";
                return;
            }

            subject.attended = attended;
            subject.total = total;
            subject.threshold = isNaN(threshold) ? 75 : clamp(threshold, 0, 100);
            persist();
            closeModal();
            renderSubjects();
            calculateAttendance();
            toast("Subject updated", "success");
        };
    }

    /* --------------------------------------------------------
       STATE / PERSISTENCE
    -------------------------------------------------------- */

    function defaultState() {
        const semId = uid();
        return {
            profile: { name: "", roll: "", branch: "" },
            semesters: [{ id: semId, label: "Semester 1", subjects: [] }],
            activeSemesterId: semId,
            theme: "light"
        };
    }

    function migrateLegacyIfPresent() {
        // v1 stored a flat "subjects" array. Bring it forward as Semester 1.
        const legacy = localStorage.getItem(LEGACY_KEY);
        if (!legacy) return null;
        try {
            const arr = JSON.parse(legacy);
            if (!Array.isArray(arr) || arr.length === 0) return null;
            const semId = uid();
            const fresh = defaultState();
            fresh.semesters = [{
                id: semId,
                label: "Semester 1",
                subjects: arr.map(s => ({
                    id: uid(),
                    name: s.name || "Untitled",
                    attended: Number(s.attended) || 0,
                    total: Number(s.total) || 0,
                    threshold: 75,
                    createdAt: Date.now(),
                    calendar: {}
                }))
            }];
            fresh.activeSemesterId = semId;
            localStorage.removeItem(LEGACY_KEY);
            return fresh;
        } catch (e) {
            return null;
        }
    }

    function load() {
        let raw = null;
        try {
            raw = localStorage.getItem(STORAGE_KEY);
        } catch (e) {
            toast("Storage is unavailable in this browser. Changes won't be saved.", "error");
        }

        if (!raw) {
            const migrated = migrateLegacyIfPresent();
            state = migrated || defaultState();
            if (migrated) toast("Imported your previous attendance data into Semester 1", "info");
            persist();
            return;
        }

        try {
            const parsed = JSON.parse(raw);
            if (!parsed || !Array.isArray(parsed.semesters) || parsed.semesters.length === 0) {
                throw new Error("malformed");
            }
            // backfill any missing fields for forward-compat
            parsed.semesters.forEach(sem => {
                sem.subjects.forEach(sub => {
                    if (typeof sub.threshold !== "number") sub.threshold = 75;
                    if (!sub.calendar) sub.calendar = {};
                    if (!sub.id) sub.id = uid();
                    if (!sub.createdAt) sub.createdAt = Date.now();
                });
            });
            state = parsed;
        } catch (e) {
            console.error("Corrupt attendance data, resetting.", e);
            toast("Saved data looked corrupted, so we started fresh. Sorry about that.", "error");
            state = defaultState();
            persist();
        }
    }

    function persist() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
        } catch (e) {
            if (e.name === "QuotaExceededError") {
                toast("Storage is full — export a backup and clear old semesters.", "error");
            } else {
                toast("Couldn't save changes.", "error");
            }
        }
    }

    function activeSemester() {
        return state.semesters.find(s => s.id === state.activeSemesterId) || state.semesters[0];
    }

    function subjectsOfActive() {
        return activeSemester().subjects;
    }

    /* --------------------------------------------------------
       THEME
    -------------------------------------------------------- */

    function toggleTheme() {
        document.body.classList.toggle("dark");
        const btn = document.getElementById("themeBtn");
        const isDark = document.body.classList.contains("dark");
        btn.innerHTML = isDark ? "☀️ Light Mode" : "🌙 Dark Mode";
        state.theme = isDark ? "dark" : "light";
        persist();
        if (attendanceChart) createChart();
    }

    function applyStoredTheme() {
        if (state.theme === "dark") {
            document.body.classList.add("dark");
            document.getElementById("themeBtn").innerHTML = "☀️ Light Mode";
        }
    }

    /* --------------------------------------------------------
       SEMESTERS
    -------------------------------------------------------- */

    function renderSemesterTabs() {
        const bar = document.getElementById("semesterBar");
        bar.innerHTML = "";
        state.semesters.forEach(sem => {
            const btn = document.createElement("button");
            btn.className = "semester-tab" + (sem.id === state.activeSemesterId ? " active" : "");
            btn.textContent = sem.label;
            btn.onclick = () => switchSemester(sem.id);
            btn.oncontextmenu = (e) => {
                e.preventDefault();
                renameSemester(sem.id);
            };
            btn.title = "Right-click to rename";
            bar.appendChild(btn);
        });
        const addBtn = document.createElement("button");
        addBtn.className = "semester-tab-add";
        addBtn.textContent = "+ New Semester";
        addBtn.onclick = addSemester;
        bar.appendChild(addBtn);
    }

    function addSemester() {
        const label = `Semester ${state.semesters.length + 1}`;
        const sem = { id: uid(), label, subjects: [] };
        state.semesters.push(sem);
        state.activeSemesterId = sem.id;
        persist();
        renderAll();
        toast(`Created ${label}`, "success");
    }

    function renameSemester(id) {
        const sem = state.semesters.find(s => s.id === id);
        if (!sem) return;
        const box = document.getElementById("modalBox");
        box.innerHTML = `
            <h3>Rename Semester</h3>
            <div class="field">
                <label class="field-label">Label</label>
                <input type="text" id="renameInput" value="${escapeHtml(sem.label)}">
            </div>
            <div class="modal-actions">
                <button class="ghost" id="modalCancelBtn">Cancel</button>
                <button id="modalSaveBtn">Save</button>
            </div>
        `;
        document.getElementById("modalOverlay").classList.add("open");
        document.getElementById("modalCancelBtn").onclick = closeModal;
        document.getElementById("modalSaveBtn").onclick = () => {
            const val = document.getElementById("renameInput").value.trim();
            if (val) {
                sem.label = val;
                persist();
                renderSemesterTabs();
            }
            closeModal();
        };
    }

    function switchSemester(id) {
        state.activeSemesterId = id;
        persist();
        renderAll();
    }

    /* --------------------------------------------------------
       SUBJECT MANAGEMENT
    -------------------------------------------------------- */

    function clearFieldErrors() {
        ["subjectName", "attendedClasses", "totalClasses"].forEach(id => {
            document.getElementById(id).classList.remove("error");
            const err = document.getElementById("err-" + id);
            if (err) { err.textContent = ""; err.classList.remove("show"); }
        });
    }

    function showFieldError(id, message) {
        document.getElementById(id).classList.add("error");
        const err = document.getElementById("err-" + id);
        if (err) { err.textContent = message; err.classList.add("show"); }
    }

    function addSubject() {
        clearFieldErrors();

        const nameInput = document.getElementById("subjectName");
        const attendedInput = document.getElementById("attendedClasses");
        const totalInput = document.getElementById("totalClasses");
        const thresholdInput = document.getElementById("subjectThreshold");

        const name = nameInput.value.trim();
        const attended = parseInt(attendedInput.value);
        const total = parseInt(totalInput.value);
        const threshold = parseInt(thresholdInput.value);

        let hasError = false;

        if (!name) {
            showFieldError("subjectName", "Enter a subject name");
            hasError = true;
        } else if (subjectsOfActive().some(s => s.name.toLowerCase() === name.toLowerCase())) {
            showFieldError("subjectName", "This subject already exists this semester");
            hasError = true;
        }

        if (isNaN(total) || total <= 0) {
            showFieldError("totalClasses", "Enter total classes held (> 0)");
            hasError = true;
        }

        if (isNaN(attended) || attended < 0) {
            showFieldError("attendedClasses", "Enter attended classes (≥ 0)");
            hasError = true;
        } else if (!isNaN(total) && attended > total) {
            showFieldError("attendedClasses", "Can't exceed total classes");
            hasError = true;
        }

        if (hasError) return;

        subjectsOfActive().push({
            id: uid(),
            name,
            attended,
            total,
            threshold: isNaN(threshold) ? 75 : clamp(threshold, 0, 100),
            createdAt: Date.now(),
            calendar: {}
        });

        persist();

        nameInput.value = "";
        attendedInput.value = "";
        totalInput.value = "";
        thresholdInput.value = "";

        renderSubjects();
        populateCalendarSubjectSelect();
        toast(`Added ${name}`, "success");
    }

    function deleteSubject(id) {
        const sem = activeSemester();
        const subject = sem.subjects.find(s => s.id === id);
        if (!subject) return;
        openConfirm(
            "Delete subject?",
            `This removes "${subject.name}" and its full attendance history. This can't be undone.`,
            () => {
                sem.subjects = sem.subjects.filter(s => s.id !== id);
                persist();
                renderSubjects();
                populateCalendarSubjectSelect();
                toast(`Deleted ${subject.name}`, "info");
            },
            "Delete"
        );
    }

    function editSubject(id) {
        const subject = subjectsOfActive().find(s => s.id === id);
        if (!subject) return;
        openEditSubject(subject);
    }

    function confirmClearAll() {
        if (subjectsOfActive().length === 0) {
            toast("No subjects to clear", "info");
            return;
        }
        openConfirm(
            "Clear all subjects?",
            `This deletes every subject in "${activeSemester().label}", including calendar history. This can't be undone.`,
            () => {
                activeSemester().subjects = [];
                persist();
                renderSubjects();
                populateCalendarSubjectSelect();
                document.getElementById("overallAttendance").innerHTML = "";
                document.getElementById("smartSuggestions").innerHTML = "";
                document.getElementById("badges").innerHTML = "";
                renderQuickStats();
                toast("All subjects cleared", "info");
            },
            "Clear All"
        );
    }

    function percentOf(subject) {
        if (subject.total === 0) return 0;
        return (subject.attended / subject.total) * 100;
    }

    function renderSubjects() {
        const container = document.getElementById("subjectsContainer");
        const search = (document.getElementById("subjectSearch").value || "").toLowerCase();
        const sortMode = document.getElementById("subjectSort").value;

        let list = subjectsOfActive().filter(s => s.name.toLowerCase().includes(search));

        if (sortMode === "name") {
            list = [...list].sort((a, b) => a.name.localeCompare(b.name));
        } else if (sortMode === "lowest") {
            list = [...list].sort((a, b) => percentOf(a) - percentOf(b));
        } else if (sortMode === "highest") {
            list = [...list].sort((a, b) => percentOf(b) - percentOf(a));
        } else {
            list = [...list].sort((a, b) => a.createdAt - b.createdAt);
        }

        if (subjectsOfActive().length === 0) {
            container.innerHTML = `
                <div class="empty-state">
                    <div class="empty-icon">📭</div>
                    <p>No subjects yet. Add one above to start tracking this semester.</p>
                </div>`;
            return;
        }

        if (list.length === 0) {
            container.innerHTML = `
                <div class="empty-state">
                    <div class="empty-icon">🔍</div>
                    <p>No subjects match "${escapeHtml(search)}".</p>
                </div>`;
            return;
        }

        container.innerHTML = list.map(subject => {
            const pct = percentOf(subject);
            const isSafe = pct >= subject.threshold;
            const streak = computeStreak(subject).current;
            return `
            <div class="subject-card ${isSafe ? "safe" : "at-risk"}">
                <div class="subject-info">
                    <h3>${escapeHtml(subject.name)}</h3>
                    <div class="subject-meta">
                        <span class="fraction">${subject.attended}/${subject.total} classes</span>
                        <span class="pct ${isSafe ? "safe-text" : "warn-text"}">${pct.toFixed(1)}%</span>
                        <span style="font-size:0.74rem;color:var(--ink-soft);">needs ${subject.threshold}%</span>
                        ${streak > 0 ? `<span class="streak-pill">🔥 ${streak}d</span>` : ""}
                    </div>
                    <div class="mini-bar">
                        <div class="mini-bar-fill" style="width:${clamp(pct, 0, 100)}%; background:${isSafe ? "var(--safe)" : "var(--warn)"};"></div>
                    </div>
                </div>
                <div class="subject-actions">
                    <button class="small ghost" onclick="App.editSubject('${subject.id}')">Edit</button>
                    <button class="small danger" onclick="App.deleteSubject('${subject.id}')">Delete</button>
                </div>
            </div>`;
        }).join("");
    }

    /* --------------------------------------------------------
       CALENDAR + STREAKS
    -------------------------------------------------------- */

    function populateCalendarSubjectSelect() {
        const sel = document.getElementById("calendarSubjectSelect");
        const subs = subjectsOfActive();
        const prevValue = sel.value;

        if (subs.length === 0) {
            sel.innerHTML = `<option value="">No subjects yet</option>`;
            document.getElementById("calendarGrid").innerHTML = "";
            document.getElementById("calendarMonthLabel").textContent = "";
            document.getElementById("currentStreak").textContent = "0";
            document.getElementById("bestStreak").textContent = "0";
            return;
        }

        sel.innerHTML = subs.map(s => `<option value="${s.id}">${escapeHtml(s.name)}</option>`).join("");
        if (subs.some(s => s.id === prevValue)) sel.value = prevValue;
        renderCalendar();
    }

    function getSelectedCalendarSubject() {
        const sel = document.getElementById("calendarSubjectSelect");
        return subjectsOfActive().find(s => s.id === sel.value);
    }

    function shiftCalendarMonth(delta) {
        calendarCursor.setMonth(calendarCursor.getMonth() + delta);
        renderCalendar();
    }

    function jumpToToday() {
        calendarCursor = new Date();
        renderCalendar();
    }

    function renderCalendar() {
        const subject = getSelectedCalendarSubject();
        const grid = document.getElementById("calendarGrid");
        const label = document.getElementById("calendarMonthLabel");

        if (!subject) {
            grid.innerHTML = "";
            label.textContent = "";
            return;
        }

        const year = calendarCursor.getFullYear();
        const month = calendarCursor.getMonth();
        label.textContent = calendarCursor.toLocaleDateString("en-US", { month: "long", year: "numeric" });

        const firstDay = new Date(year, month, 1).getDay();
        const daysInMonth = new Date(year, month + 1, 0).getDate();
        const todayStr = todayKey();

        let html = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"]
            .map(d => `<div class="cal-dow">${d}</div>`).join("");

        for (let i = 0; i < firstDay; i++) {
            html += `<div class="cal-day empty"></div>`;
        }

        for (let day = 1; day <= daysInMonth; day++) {
            const dateObj = new Date(year, month, day);
            const dateStr = todayKey(dateObj);
            const status = subject.calendar[dateStr];
            const isFuture = dateStr > todayStr;
            const isToday = dateStr === todayStr;

            let cls = "cal-day";
            if (status === "present") cls += " present";
            else if (status === "absent") cls += " absent";
            if (isFuture) cls += " future";
            if (isToday) cls += " today";

            html += `<div class="${cls}" ${isFuture ? "" : `onclick="App.cycleDayStatus('${subject.id}', '${dateStr}')"`} title="${dateStr}">${day}</div>`;
        }

        grid.innerHTML = html;

        const streaks = computeStreak(subject);
        document.getElementById("currentStreak").textContent = streaks.current;
        document.getElementById("bestStreak").textContent = streaks.best;
    }

    function cycleDayStatus(subjectId, dateStr) {
        const subject = subjectsOfActive().find(s => s.id === subjectId);
        if (!subject) return;

        const current = subject.calendar[dateStr];
        let next;
        if (!current) next = "present";
        else if (current === "present") next = "absent";
        else next = null; // clear

        // Adjust attended/total counters to stay consistent with calendar edits
        if (current === "present") {
            subject.attended = Math.max(0, subject.attended - 1);
            subject.total = Math.max(0, subject.total - 1);
        } else if (current === "absent") {
            subject.total = Math.max(0, subject.total - 1);
        }

        if (next === "present") {
            subject.attended += 1;
            subject.total += 1;
        } else if (next === "absent") {
            subject.total += 1;
        }

        if (next === null) {
            delete subject.calendar[dateStr];
        } else {
            subject.calendar[dateStr] = next;
        }

        persist();
        renderCalendar();
        renderSubjects();
    }

    function computeStreak(subject) {
        const dates = Object.keys(subject.calendar).sort();
        if (dates.length === 0) return { current: 0, best: 0 };

        let best = 0, run = 0, prevDate = null;
        let current = 0;

        // best streak across all history (consecutive calendar days marked "present")
        for (const d of dates) {
            const status = subject.calendar[d];
            const dObj = new Date(d);
            if (status === "present") {
                if (prevDate) {
                    const diffDays = Math.round((dObj - prevDate) / 86400000);
                    run = diffDays === 1 ? run + 1 : 1;
                } else {
                    run = 1;
                }
                best = Math.max(best, run);
                prevDate = dObj;
            } else {
                run = 0;
                prevDate = dObj;
            }
        }

        // current streak: walk backward starting today. If today isn't marked
        // yet (common — you usually mark *after* class), skip just that one day
        // so an unmarked "today" doesn't wipe out yesterday's active streak.
        let cursor = new Date();
        const todayStatus = subject.calendar[todayKey(cursor)];
        if (!todayStatus) {
            cursor.setDate(cursor.getDate() - 1);
        }

        while (true) {
            const key = todayKey(cursor);
            const status = subject.calendar[key];
            if (status === "present") {
                current += 1;
                cursor.setDate(cursor.getDate() - 1);
            } else {
                // absent, or unmarked day further back: streak ends here
                break;
            }
        }

        return { current, best };
    }

    /* --------------------------------------------------------
       CALCULATIONS / DASHBOARD
    -------------------------------------------------------- */

    function renderQuickStats() {
        const subs = subjectsOfActive();
        const container = document.getElementById("quickStats");
        if (subs.length === 0) {
            container.innerHTML = "";
            return;
        }
        const totalAttended = subs.reduce((a, s) => a + s.attended, 0);
        const totalClasses = subs.reduce((a, s) => a + s.total, 0);
        const atRisk = subs.filter(s => percentOf(s) < s.threshold).length;
        const overall = totalClasses ? (totalAttended / totalClasses) * 100 : 0;

        container.innerHTML = `
            <div class="stat-card">
                <div class="stat-value">${subs.length}</div>
                <div class="stat-name">Subjects</div>
            </div>
            <div class="stat-card">
                <div class="stat-value">${totalClasses}</div>
                <div class="stat-name">Classes held</div>
            </div>
            <div class="stat-card">
                <div class="stat-value" style="color:${overall >= 75 ? "var(--safe)" : "var(--warn)"}">${overall.toFixed(1)}%</div>
                <div class="stat-name">Overall</div>
            </div>
            <div class="stat-card">
                <div class="stat-value" style="color:${atRisk > 0 ? "var(--warn)" : "var(--safe)"}">${atRisk}</div>
                <div class="stat-name">At risk</div>
            </div>
        `;
    }

    function calculateAttendance() {
        const subjects = subjectsOfActive();
        renderQuickStats();

        if (subjects.length === 0) {
            toast("Add subjects first", "error");
            document.getElementById("overallAttendance").innerHTML = "";
            document.getElementById("smartSuggestions").innerHTML = "";
            document.getElementById("badges").innerHTML = "";
            if (attendanceChart) { attendanceChart.destroy(); attendanceChart = null; }
            return;
        }

        let totalAttended = 0, totalClasses = 0;
        subjects.forEach(s => { totalAttended += s.attended; totalClasses += s.total; });

        const overall = totalClasses ? (totalAttended / totalClasses) * 100 : 0;

        let colorClass = overall >= 90 ? "green" : overall >= 75 ? "blue" : "red";
        let boxClass = overall >= 75 ? "safe" : "warn";

        let skipClasses = 0;
        if (overall >= 75 && totalClasses > 0) {
            skipClasses = Math.floor((totalAttended / 0.75) - totalClasses);
        }

        let neededClasses = 0;
        if (overall < 75) {
            neededClasses = Math.ceil(((0.75 * totalClasses) - totalAttended) / 0.25);
        }

        document.getElementById("overallAttendance").innerHTML = `
            <div class="dashboard-box ${boxClass}">
                <div class="big-stat">${overall.toFixed(2)}%</div>
                <div class="stat-label">Overall attendance across ${subjects.length} subject${subjects.length > 1 ? "s" : ""}</div>
                <div class="progress-container">
                    <div class="progress-bar ${colorClass}" style="width:${clamp(overall, 0, 100)}%;">${overall.toFixed(1)}%</div>
                </div>
                <br>
                ${overall >= 75
                    ? `<p class="success">Eligible ✅</p><p>You can skip up to <strong>${skipClasses}</strong> more class${skipClasses === 1 ? "" : "es"} and stay above 75%.</p>`
                    : `<p class="warning">Attendance Shortage ⚠️</p><p>Attend the next <strong>${neededClasses}</strong> classes continuously to cross 75%.</p>`
                }
            </div>
        `;

        generateSuggestions(overall, subjects);
        generateBadges(overall);
        createChart();
    }

    function predictAttendance() {
        const input = document.getElementById("futureClasses");
        const future = parseInt(input.value);
        const subjects = subjectsOfActive();

        if (subjects.length === 0) {
            toast("Add subjects first", "error");
            return;
        }
        if (isNaN(future) || future <= 0) {
            toast("Enter a positive number of upcoming classes", "error");
            return;
        }

        let attended = 0, total = 0;
        subjects.forEach(s => { attended += s.attended; total += s.total; });

        const futurePercent = total + future ? ((attended + future) / (total + future)) * 100 : 0;
        const delta = futurePercent - (total ? (attended / total) * 100 : 0);

        document.getElementById("predictionResult").innerHTML = `
            <div class="dashboard-box ${futurePercent >= 75 ? "safe" : "warn"}">
                Attending all <strong>${future}</strong> upcoming classes brings you to
                <strong>${futurePercent.toFixed(2)}%</strong>
                <span style="color:${delta >= 0 ? "var(--safe)" : "var(--warn)"}">(${delta >= 0 ? "+" : ""}${delta.toFixed(2)} pts)</span>
            </div>
        `;
    }

    function simulateMiss() {
        const input = document.getElementById("missedClasses");
        const miss = parseInt(input.value);
        const subjects = subjectsOfActive();

        if (subjects.length === 0) {
            toast("Add subjects first", "error");
            return;
        }
        if (isNaN(miss) || miss <= 0) {
            toast("Enter a positive number of classes", "error");
            return;
        }

        let attended = 0, total = 0;
        subjects.forEach(s => { attended += s.attended; total += s.total; });

        const result = (total + miss) ? (attended / (total + miss)) * 100 : 0;
        const stillSafe = result >= 75;

        document.getElementById("simulationResult").innerHTML = `
            <div class="dashboard-box ${stillSafe ? "safe" : "warn"}">
                Missing <strong>${miss}</strong> more class${miss === 1 ? "" : "es"} drops you to
                <strong>${result.toFixed(2)}%</strong>
                ${stillSafe ? `<p class="success" style="margin-top:6px;">Still eligible ✅</p>` : `<p class="warning" style="margin-top:6px;">Falls below 75% ⚠️</p>`}
            </div>
        `;
    }

    function generateSuggestions(overall, subjects) {
        let suggestions = [];

        if (overall >= 90) {
            suggestions.push("Excellent overall attendance — you have a healthy buffer.");
        } else if (overall >= 75) {
            suggestions.push("You're eligible, but keep an eye on subjects close to the line.");
        } else {
            suggestions.push("Overall attendance is below 75%. Prioritize the subjects below.");
        }

        const risky = subjects.filter(s => percentOf(s) < s.threshold);
        if (risky.length > 0) {
            const names = risky.map(s => s.name).join(", ");
            suggestions.push(`Below threshold: ${names}. These need the most attention.`);
        }

        document.getElementById("smartSuggestions").innerHTML = `
            <div class="dashboard-box">
                <h3 style="font-family:var(--font-display);font-size:1.05rem;margin-bottom:8px;">Smart Suggestions</h3>
                ${suggestions.map(s => `<p style="margin-bottom:4px;">• ${escapeHtml(s)}</p>`).join("")}
            </div>
        `;
    }

    function generateBadges(overall) {
        let html = "";
        if (overall >= 90) html += `<span class="badge badge-gold">🏆 Attendance Champion</span>`;
        if (overall >= 80) html += `<span class="badge badge-blue">⭐ Consistent Student</span>`;
        if (overall >= 75) html += `<span class="badge badge-green">✅ Exam Eligible</span>`;
        document.getElementById("badges").innerHTML = html;
    }

    /* --------------------------------------------------------
       CHART
    -------------------------------------------------------- */

    function createChart() {
        const ctx = document.getElementById("attendanceChart");
        const subjects = subjectsOfActive();
        const isDark = document.body.classList.contains("dark");

        const labels = subjects.map(s => s.name);
        const values = subjects.map(s => percentOf(s));
        const colors = subjects.map(s => percentOf(s) >= s.threshold ? "#5C8A5C" : "#C1502E");

        if (attendanceChart) attendanceChart.destroy();

        attendanceChart = new Chart(ctx, {
            type: "bar",
            data: {
                labels,
                datasets: [{
                    label: "Attendance %",
                    data: values,
                    backgroundColor: colors,
                    borderRadius: 6,
                    maxBarThickness: 48
                }]
            },
            options: {
                responsive: true,
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        callbacks: {
                            label: (ctx) => `${ctx.parsed.y.toFixed(1)}%`
                        }
                    }
                },
                scales: {
                    y: {
                        beginAtZero: true,
                        max: 100,
                        grid: { color: isDark ? "#322F26" : "#D9D3C7" },
                        ticks: { color: isDark ? "#A8A296" : "#5C5750" }
                    },
                    x: {
                        grid: { display: false },
                        ticks: { color: isDark ? "#A8A296" : "#5C5750" }
                    }
                }
            }
        });
    }

    /* --------------------------------------------------------
       EXPORT / IMPORT
    -------------------------------------------------------- */

    function exportData() {
        const data = JSON.stringify(state, null, 2);
        const blob = new Blob([data], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `attendance-backup-${todayKey()}.json`;
        a.click();
        URL.revokeObjectURL(url);
        toast("Backup downloaded", "success");
    }

    function importData(file) {
        if (!file) return;
        if (!file.name.endsWith(".json")) {
            toast("Please choose a .json backup file", "error");
            return;
        }
        const reader = new FileReader();
        reader.onload = (e) => {
            try {
                const parsed = JSON.parse(e.target.result);
                if (!parsed || !Array.isArray(parsed.semesters)) {
                    throw new Error("Missing semesters array");
                }
                openConfirm(
                    "Replace current data?",
                    "Importing this backup will replace all current semesters, subjects, and calendar history.",
                    () => {
                        parsed.semesters.forEach(sem => {
                            sem.subjects.forEach(sub => {
                                if (typeof sub.threshold !== "number") sub.threshold = 75;
                                if (!sub.calendar) sub.calendar = {};
                                if (!sub.id) sub.id = uid();
                                if (!sub.createdAt) sub.createdAt = Date.now();
                            });
                        });
                        state = parsed;
                        if (!state.activeSemesterId || !state.semesters.some(s => s.id === state.activeSemesterId)) {
                            state.activeSemesterId = state.semesters[0].id;
                        }
                        persist();
                        renderAll();
                        toast("Backup imported successfully", "success");
                    },
                    "Replace Data"
                );
            } catch (err) {
                toast("That file doesn't look like a valid backup.", "error");
            }
        };
        reader.onerror = () => toast("Couldn't read that file.", "error");
        reader.readAsText(file);
    }

    /* --------------------------------------------------------
       PDF REPORT
    -------------------------------------------------------- */

    function generatePDF() {
        const subjects = subjectsOfActive();
        if (subjects.length === 0) {
            toast("Add subjects before generating a report", "error");
            return;
        }

        const { jsPDF } = window.jspdf;
        const doc = new jsPDF();
        const sem = activeSemester();

        doc.setFont("helvetica", "bold");
        doc.setFontSize(18);
        doc.text("Attendance Report", 20, 20);

        doc.setFontSize(10);
        doc.setFont("helvetica", "normal");
        doc.text(`Semester: ${sem.label}`, 20, 30);
        if (state.profile.name) doc.text(`Student: ${state.profile.name}`, 20, 36);
        if (state.profile.roll) doc.text(`Roll No: ${state.profile.roll}`, 20, 42);
        doc.text(`Generated: ${new Date().toLocaleDateString()}`, 20, 48);

        let y = 60;
        doc.setFont("helvetica", "bold");
        doc.text("Subject", 20, y);
        doc.text("Attended/Total", 100, y);
        doc.text("Percent", 150, y);
        doc.text("Status", 175, y);
        y += 4;
        doc.setLineWidth(0.2);
        doc.line(20, y, 190, y);
        y += 8;

        doc.setFont("helvetica", "normal");
        let totalAttended = 0, totalClasses = 0;

        subjects.forEach(subject => {
            const percent = percentOf(subject);
            totalAttended += subject.attended;
            totalClasses += subject.total;
            const status = percent >= subject.threshold ? "Eligible" : "Shortage";

            doc.text(subject.name.substring(0, 35), 20, y);
            doc.text(`${subject.attended}/${subject.total}`, 100, y);
            doc.text(`${percent.toFixed(1)}%`, 150, y);
            doc.setTextColor(status === "Eligible" ? "#5C8A5C" : "#C1502E");
            doc.text(status, 175, y);
            doc.setTextColor("#000000");
            y += 9;

            if (y > 270) {
                doc.addPage();
                y = 20;
            }
        });

        const overall = totalClasses ? (totalAttended / totalClasses) * 100 : 0;
        y += 6;
        doc.line(20, y, 190, y);
        y += 10;
        doc.setFont("helvetica", "bold");
        doc.text(`Overall Attendance: ${overall.toFixed(2)}%`, 20, y);

        doc.save(`Attendance_Report_${sem.label.replace(/\s+/g, "_")}.pdf`);
        toast("PDF report downloaded", "success");
    }

    /* --------------------------------------------------------
       PROFILE
    -------------------------------------------------------- */

    function bindProfileFields() {
        const nameEl = document.getElementById("studentName");
        const rollEl = document.getElementById("rollNumber");
        const branchEl = document.getElementById("branch");
        const semLabelEl = document.getElementById("semesterLabel");

        nameEl.value = state.profile.name || "";
        rollEl.value = state.profile.roll || "";
        branchEl.value = state.profile.branch || "";
        semLabelEl.value = activeSemester().label || "";

        nameEl.addEventListener("input", () => { state.profile.name = nameEl.value; persist(); });
        rollEl.addEventListener("input", () => { state.profile.roll = rollEl.value; persist(); });
        branchEl.addEventListener("input", () => { state.profile.branch = branchEl.value; persist(); });
        semLabelEl.addEventListener("change", () => {
            if (semLabelEl.value.trim()) {
                activeSemester().label = semLabelEl.value.trim();
                persist();
                renderSemesterTabs();
            }
        });
    }

    /* --------------------------------------------------------
       RENDER ALL
    -------------------------------------------------------- */

    function renderAll() {
        renderSemesterTabs();
        renderSubjects();
        populateCalendarSubjectSelect();
        renderQuickStats();
        calculateAttendance();

        const semLabelEl = document.getElementById("semesterLabel");
        if (semLabelEl) semLabelEl.value = activeSemester().label || "";

        document.getElementById("predictionResult").innerHTML = "";
        document.getElementById("simulationResult").innerHTML = "";
    }

    /* --------------------------------------------------------
       INIT
    -------------------------------------------------------- */

    function init() {
        load();
        applyStoredTheme();
        bindProfileFields();
        renderAll();

        document.getElementById("importFile").addEventListener("change", (e) => {
            importData(e.target.files[0]);
            e.target.value = "";
        });

        document.getElementById("modalOverlay").addEventListener("click", (e) => {
            if (e.target.id === "modalOverlay") closeModal();
        });

        document.addEventListener("keydown", (e) => {
            if (e.key === "Escape") closeModal();
        });
    }

    document.addEventListener("DOMContentLoaded", init);

    /* --------------------------------------------------------
       PUBLIC API (called from inline onclick= in HTML)
    -------------------------------------------------------- */
    return {
        toggleTheme,
        addSubject,
        deleteSubject,
        editSubject,
        confirmClearAll,
        renderSubjects,
        calculateAttendance,
        predictAttendance,
        simulateMiss,
        exportData,
        generatePDF,
        shiftCalendarMonth,
        jumpToToday,
        renderCalendar,
        cycleDayStatus
    };

})();