// Local preview only. The separate launcher must re-read the files in the target project.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec } from "herdr";
import { button, segments, TEXT, PAD } from "./kit.js";
import { modelExample, READ_MODELS, parseConfig, PickerError, planCrew } from "./picker.js";
import { ROSTER_MODELS } from "./sources.js";
import { HARNESS } from "./usage.js";

const sizes = [["solo", "Solo"], ["review", "Review"], ["panel", "Panel"]];
const modes = [["strict", "Distinct"], ["fallback", "Fallback"], ["same", "Same"]];
const policy = {
  strict: "Require a different provider for each seat.",
  fallback: "Prefer known capacity, then different providers. Seats may share.",
  same: "Use one provider for the whole crew.",
};
const settings = "Save models.json in your crewdesk configuration folder (normally ~/.config/crewdesk). Replace the example IDs with models you can use.";
const note = (t, text, colour = t.muted) => div().text_size(TEXT.small).text_color(colour).child(text);

export function toggleCrew(view, cx) {
  if (view.crew) {
    view.crew = null;
    cx.notify();
    return;
  }
  const state = view.crew = { busy: true, allowUnknown: false };
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      let r = await exec("sh", ["-c", READ_MODELS], { on: null, timeout: 6000 });
      if (r.code === 3 && ROSTER_MODELS) {
        r = await exec("sh", ["-c", ROSTER_MODELS], { on: null, timeout: 6000 });
        state.roster = true;
      }
      if (r.code === 3) state.setup = true;
      else if (r.code === 127) state.error = "Install Bun to read your model list.";
      else if (r.code !== 0) state.error = "Check the format, ownership and permissions of models.json.";
      else {
        const { config, installed } = JSON.parse(r.stdout);
        const { mode, preset } = parseConfig(config);
        Object.assign(state, { config, installed, mode, preset });
      }
    } catch (error) {
      state.error = error instanceof PickerError ? error.message : "Could not read your local model list.";
    } finally {
      state.busy = false;
      if (view.crew === state) cx.notify();
    }
  });
}

export function crewPanel(t, state, snapshot, nowMs) {
  const box = v_flex().id("uv-crew").mx(PAD).p(12).gap(8).flex_none().rounded(10).bg(t.surface).border(1).border_color(t.border);
  const copy = (label, text) => button(t, "uv-copy", label, (cx) => {
    try { cx.write_to_clipboard(text); state.message = "Copied"; }
    catch { state.message = "Copy failed. Focus this window and try again."; }
    cx.notify();
  });
  const row = () => h_flex().gap(7).flex_wrap().items_center();
  const pick = (field) => (value, cx) => {
    state[field] = value;
    state.message = null;
    cx.notify();
  };
  box.child(row().child(div().font_semibold().text_size(16).child("Plan a crew")).child(note(t, state.roster && state.config ? "Crew roster · preview only" : "Local preview only")));
  if (state.busy) return box.child(note(t, "Checking your models…"));
  if (!state.config) return box
    .when(Boolean(state.error), (e) => e.child(note(t, state.error, t.working)))
    .child(note(t, settings))
    .child(row().child(copy("Copy example JSON", JSON.stringify(modelExample, null, 2))).child(note(t, "Reopen the planner to reload.")))
    .when(Boolean(state.message), (e) => e.child(note(t, state.message)));
  box.child(row()
    .child(segments(t, "uv-size", sizes, state.preset, pick("preset")))
    .child(segments(t, "uv-mode", modes, state.mode, pick("mode"))))
    .child(note(t, policy[state.mode] + " Keep " + (state.config.reservePct ?? 5) + "% in reserve."))
    .child(row().child(button(t, "uv-unknown", state.allowUnknown ? "Allow unknown ✓" : "Allow unknown", (cx) => pick("allowUnknown")(!state.allowUnknown, cx),
      { strong: state.allowUnknown, tip: "Permit unknown or stale quota for this preview. A known limit still blocks a provider." }))
      .child(note(t, state.allowUnknown ? "May spend unmeasured quota" : "Fresh readings only", state.allowUnknown ? t.working : t.muted)));
  if (!snapshot) return box.child(note(t, "Waiting for a successful local quota read.", t.working));
  let plan;
  try {
    plan = planCrew({ ...state.config, mode: state.mode, preset: state.preset }, snapshot, state.installed, { nowMs, allowUnknown: state.allowUnknown });
  } catch (error) {
    return box.child(note(t, error instanceof PickerError ? error.message : "Unable to check the crew against local quotas.", t.working));
  }
  if (!plan.seats.length) box.child(note(t, "No complete crew fits. Check roles, quotas and installed harnesses.", t.working));
  else {
    for (const [i, seat] of plan.seats.entries()) {
      box.child(h_flex().items_center().h(30).px(8).gap(6).rounded(7).bg(t.raised)
        .child(note(t, i ? "Reviewer " + i : "Implementer").w(66).flex_none())
        .child(div().font_medium().text_color(t.accent).flex_none().child(HARNESS[seat.provider]))
        .child(div().min_w(0).flex_1().text_right().truncate().tooltip(seat.model).child(seat.model))
        .when(seat.unknown, (el) => el.child(note(t, seat.reason, t.working))));
    }
    const text = plan.seats.map((s) => [s.role, HARNESS[s.provider], s.model, s.reason].join(" · ")).join("\n");
    box.child(row().child(copy("Copy plan", plan.diversity + "\n" + text))
      .child(note(t, plan.diversity, plan.diversity === "shared provider" ? t.working : t.accent))
      .when(Boolean(state.message), (e) => e.child(note(t, state.message))));
  }
  for (const [harness, reason] of new Map(plan.excluded.map((c) => [c.harness, c.reason]))) box.child(note(t, harness + " · " + reason));
  return box;
}
