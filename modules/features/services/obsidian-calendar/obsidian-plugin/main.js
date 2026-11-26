/* Calendar Task: a "Create or edit task" dialog for Tasks-plugin tasks that also
 * edits what obsidian-calendar exports: 🕒 time, 📍 location, 🔔 reminders and
 * the (cal:: id) override.
 *
 * Written line layout (Tasks only reads its emoji fields at the END of a line,
 * so our icons go before them; a 📍 location runs until the next icon or #tag):
 *
 *   - [ ] Dentist 🕒 14:00-15:00 📍 Évry 🔔 30m ⏫ 🔁 every week ⏳ 2026-11-20
 *
 * Older inline fields ([time:: …], (where:: …), [location:: …], [remind:: …])
 * are read and rewritten as icons.
 *
 * Plain CommonJS, no build step. Installed into the vault by home-manager,
 * together with a generated config.json (calendars and default reminders).
 */
const { Plugin, Modal, Setting, Notice } = require("obsidian");

const TASK_RE = /^(\s*(?:[-*+]|\d+[.)])\s+\[(.)\]\s+)(.*)$/;
const LIST_RE = /^(\s*(?:[-*+]|\d+[.)])\s+)(.*)$/;
const FIELD_RE = /\[([A-Za-z][\w-]*)::\s*([^\]]*)\]|\(([A-Za-z][\w-]*)::\s*([^)]*)\)/g;
const SIG_RE = /(📅|📆|🗓|⏳|⌛|🛫|➕|✅|❌|🔁|🆔|⛔|🏁|🔺|⏫|🔼|🔽|⏬|🕒|📍|🔔)\uFE0F?/u;
const ICONS = { "🕒": "time", "📍": "where", "🔔": "remind" };
const ALIAS = { "📆": "📅", "🗓": "📅", "⌛": "⏳" };
const DATE_SIGS = ["➕", "🛫", "⏳", "📅", "❌", "✅"];
const PRIORITIES = { "": "Normal", "🔺": "Highest", "⏫": "High", "🔼": "Medium", "🔽": "Low", "⏬": "Lowest" };
const ORDER = ["🔁", "➕", "🛫", "⏳", "📅", "❌", "✅", "🆔", "⛔", "🏁"];
const MANAGED = { time: "time", where: "where", location: "where", remind: "remind", cal: "cal" };
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function parseTask(body) {
  const t = { description: "", priority: "", sig: {}, fields: {}, extraFields: [], blockLink: "" };
  const bl = body.match(/\s+(\^[\w-]+)\s*$/);
  if (bl) {
    t.blockLink = bl[1];
    body = body.slice(0, bl.index);
  }
  body = body.replace(FIELD_RE, (all, k1, v1, k2, v2) => {
    const [key, value] = k1 ? [k1, v1] : [k2, v2];
    const k = MANAGED[key.toLowerCase()];
    if (k) t.fields[k] = value.trim();
    else t.extraFields.push(all);
    return " ";
  });
  // split() with a capture group: [text, sig, text, sig, text, ...]
  const parts = body.split(new RegExp(SIG_RE.source, "gu"));
  const desc = [parts[0]];
  for (let i = 1; i < parts.length; i += 2) {
    const s = ALIAS[parts[i]] || parts[i];
    let rest = parts[i + 1] || "";
    if (s in PRIORITIES) {
      t.priority = s;
    } else if (s in ICONS) {
      const m = s === "🕒"
        ? rest.match(/^\s*(\d{1,2}[:h]\d{2}(?:\s*[-–]\s*\d{1,2}[:h]\d{2})?)/)
        : rest.match(/^\s*([^#^]*)/);
      // an inline field on the same line wins, as in the exporter
      if (m && !(ICONS[s] in t.fields)) t.fields[ICONS[s]] = m[1].trim();
      if (m) rest = rest.slice(m[0].length);
    } else {
      let m = null;
      if (DATE_SIGS.includes(s)) m = rest.match(/^\s*(\d{4}-\d{2}-\d{2})/);
      else if (s === "🔁") m = rest.match(/^\s*([^#]*)/);
      else if (s === "🆔" || s === "🏁") m = rest.match(/^\s*([\w-]+)/);
      else if (s === "⛔") m = rest.match(/^\s*([\w-]+(?:\s*,\s*[\w-]+)*)/);
      t.sig[s] = m ? m[1].trim() : "";
      if (m) rest = rest.slice(m[0].length);
    }
    desc.push(rest);
  }
  t.description = desc.join(" ").replace(/\s{2,}/g, " ").trim();
  return t;
}

function formatTask(t) {
  const out = [t.description.trim()];
  const f = t.fields;
  if (f.time) out.push(`🕒 ${f.time}`);
  if (f.where) out.push(`📍 ${f.where}`);
  if (f.remind) out.push(`🔔 ${f.remind}`);
  if (f.cal) out.push(`(cal:: ${f.cal})`);
  out.push(...t.extraFields);
  if (t.priority) out.push(t.priority);
  for (const s of ORDER) {
    if (t.sig[s] !== undefined) out.push(`${s} ${t.sig[s]}`.trim());
  }
  if (t.blockLink) out.push(t.blockLink);
  return out.filter(Boolean).join(" ");
}

/** "9h00" / "9:00" -> "09:00"; anything else -> "" */
function normTime(s) {
  const m = (s || "").trim().match(/^(\d{1,2})[:h](\d{2})$/);
  return m ? `${m[1].padStart(2, "0")}:${m[2]}` : "";
}

class TaskModal extends Modal {
  constructor(app, config, task, isNew, onSubmit) {
    super(app);
    this.config = config;
    this.task = task;
    this.isNew = isNew;
    this.onSubmit = onSubmit;
    const [start, end] = (task.fields.time || "").split(/\s*[-–]\s*/);
    this.start = normTime(start);
    this.end = normTime(end);
    this.badTime = !!task.fields.time && !this.start;
  }

  onOpen() {
    const t = this.task;
    const c = this.config;
    this.titleEl.setText(this.isNew ? "Create calendar task" : "Edit calendar task");
    this.modalEl.addClass("calendar-task-modal");
    const el = this.contentEl;
    const refresh = () => this.preview && this.preview.setText(this.line());

    new Setting(el).setName("Description").setClass("calendar-task-wide").addText((x) => {
      x.setPlaceholder("Dentist #Life").setValue(t.description).onChange((v) => {
        t.description = v;
        refresh();
      });
      this.focusEl = x.inputEl;
    });

    const dateInput = (name, sig, desc) =>
      new Setting(el).setName(name).setDesc(desc).addText((x) => {
        x.inputEl.type = "date";
        x.setValue(t.sig[sig] || "").onChange((v) => {
          if (v) t.sig[sig] = v;
          else delete t.sig[sig];
          refresh();
        });
      });
    dateInput("⏳ Scheduled", "⏳", "The calendar uses this date…");
    dateInput("📅 Due", "📅", "…or this one when there is no scheduled date.");

    const timeDesc = this.badTime
      ? `Current value "${t.fields.time}" was not understood and will be replaced.`
      : "Empty start = all-day. Empty end = default duration" +
        (c.default_duration_minutes ? ` (${c.default_duration_minutes} min).` : ".");
    const times = new Setting(el).setName("🕒 Time").setDesc(timeDesc);
    times.settingEl.addClass("calendar-task-row");
    for (const which of ["start", "end"]) {
      times.addText((x) => {
        x.inputEl.type = "time";
        x.inputEl.setAttr("aria-label", which);
        x.setValue(this[which]).onChange((v) => {
          this[which] = v;
          refresh();
        });
      });
    }

    new Setting(el).setName("📍 Location").setClass("calendar-task-wide").addText((x) =>
      x.setPlaceholder("Évry").setValue(t.fields.where || "").onChange((v) => {
        // characters that would end the location early are dropped
        t.fields.where = v.replace(new RegExp(SIG_RE.source, "gu"), "").replace(/[#^]/g, "").trim();
        refresh();
      })
    );

    const defaults = [
      c.default_reminders_timed && `${c.default_reminders_timed.join(", ")} timed`,
      c.default_reminders_allday && `${c.default_reminders_allday.join(", ")} all-day`,
    ].filter(Boolean);
    new Setting(el)
      .setName("🔔 Reminders")
      .setDesc("Before the start, e.g. 10m, 1h30m, 1d — or none." +
        (defaults.length ? ` Empty = default (${defaults.join(" / ")}).` : ""))
      .addText((x) =>
        x.setPlaceholder("30m, 1d").setValue(t.fields.remind || "").onChange((v) => {
          t.fields.remind = v.replace(new RegExp(SIG_RE.source, "gu"), "").replace(/[#^]/g, "").trim();
          refresh();
        })
      );

    new Setting(el).setName("🗂 Calendar").setDesc("Auto = from tags, then folder.").addDropdown((d) => {
      d.addOption("", "Auto");
      for (const cal of c.calendars || []) d.addOption(cal.id, cal.name);
      if (t.fields.cal && !(c.calendars || []).some((cal) => cal.id === t.fields.cal))
        d.addOption(t.fields.cal, t.fields.cal);
      d.setValue(t.fields.cal || "").onChange((v) => {
        t.fields.cal = v;
        refresh();
      });
    });

    new Setting(el)
      .setName("🔁 Recurrence")
      .setDesc("every day · every week on Monday, Thursday · every 2 weeks · every month on the 15th · every weekday")
      .setClass("calendar-task-wide")
      .addText((x) =>
        x.setPlaceholder("every week").setValue(t.sig["🔁"] || "").onChange((v) => {
          if (v.trim()) t.sig["🔁"] = v.trim();
          else delete t.sig["🔁"];
          refresh();
        })
      );

    new Setting(el).setName("Priority").addDropdown((d) => {
      for (const [k, v] of Object.entries(PRIORITIES)) d.addOption(k, k ? `${k} ${v}` : v);
      d.setValue(t.priority).onChange((v) => {
        t.priority = v;
        refresh();
      });
    });

    this.preview = el.createEl("div", { cls: "calendar-task-preview" });
    refresh();

    new Setting(el)
      .addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((b) => b.setButtonText(this.isNew ? "Create" : "Apply").setCta().onClick(() => this.submit()));

    this.scope.register([], "Enter", (e) => {
      e.preventDefault();
      this.submit();
      return false;
    });
    setTimeout(() => this.focusEl && this.focusEl.focus(), 0);
  }

  line() {
    const f = this.task.fields;
    f.time = this.start ? (this.end ? `${this.start}-${this.end}` : this.start) : "";
    return formatTask(this.task);
  }

  submit() {
    if (!this.task.description.trim()) {
      new Notice("A task needs a description.");
      return;
    }
    if (this.end && !this.start) {
      new Notice("Set a start time (or clear the end time).");
      return;
    }
    if (!this.task.sig["⏳"] && !this.task.sig["📅"]) {
      new Notice("No scheduled or due date: the task will not appear in the calendar.");
    }
    this.onSubmit(this.line());
    this.close();
  }

  onClose() {
    this.contentEl.empty();
  }
}

class CalendarTaskPlugin extends Plugin {
  async onload() {
    try {
      this.config = JSON.parse(await this.app.vault.adapter.read(`${this.manifest.dir}/config.json`));
    } catch (e) {
      this.config = { calendars: [] };
    }

    this.addCommand({
      id: "create-or-edit",
      name: "Create or edit task",
      icon: "calendar-clock",
      editorCallback: (editor, ctx) => this.openFor(editor, ctx && ctx.file),
    });

    this.registerEvent(
      this.app.workspace.on("editor-menu", (menu, editor, ctx) => {
        menu.addItem((item) =>
          item
            .setTitle("Create or edit calendar task")
            .setIcon("calendar-clock")
            .onClick(() => this.openFor(editor, ctx && ctx.file))
        );
      })
    );
  }

  openFor(editor, file) {
    const lineNo = editor.getCursor().line;
    const line = editor.getLine(lineNo);
    let m, prefix, body;
    let isNew = true;
    if ((m = line.match(TASK_RE))) {
      [prefix, body, isNew] = [m[1], m[3], false];
    } else if ((m = line.match(LIST_RE))) {
      [prefix, body] = [`${m[1]}[ ] `, m[2]];
    } else {
      [prefix, body] = [`${line.match(/^\s*/)[0]}- [ ] `, line.trim()];
    }

    const task = parseTask(body);
    // a new task in a daily note (named YYYY-MM-DD) is scheduled on that day
    if (isNew && !task.sig["⏳"] && !task.sig["📅"] && file && ISO_DATE.test(file.basename)) {
      task.sig["⏳"] = file.basename;
    }

    new TaskModal(this.app, this.config, task, isNew, (text) => {
      const current = editor.getLine(lineNo);
      if (current !== line) {
        new Notice("The line changed while the dialog was open; nothing written.");
        return;
      }
      editor.setLine(lineNo, prefix + text);
      editor.setCursor({ line: lineNo, ch: (prefix + text).length });
    }).open();
  }
}

module.exports = CalendarTaskPlugin;
module.exports.default = CalendarTaskPlugin;
