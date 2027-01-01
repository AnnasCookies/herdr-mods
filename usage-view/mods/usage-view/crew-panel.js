// Local preview only. The separate launcher must re-read the files in the target project.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { appHome, exec } from "herdr";
import { windowsCall, WIN_MODELS } from "./windows.js";
import { button, segments, TEXT, PAD } from "./kit.js";
import { modelExample, READ_MODELS, parseConfig, PickerError, planCrew } from "./picker.js";
import { ROSTER_MODELS, WIN_ROSTER } from "./sources.js";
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
      const read = (script, native) => view.windows
        ? exec(...windowsCall(native, [], null, 6000, appHome()))
        : exec("sh", ["-c", script], { on: null, timeout: 6000 });
      let r = await read(READ_MODELS, WIN_MODELS);
      if (r.code === 3 && ROSTER_MODELS) {
        r = await read(ROSTER_MODELS, WIN_ROSTER);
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

export function crewPanel(t, state, snapshot, nowMs, wide) {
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
      { strong: state.allowUnknown, tip: "Include missing, stale or failed refreshes last. Known limits and disabled providers still apply." }))
      .child(note(t, state.allowUnknown ? "May spend unmeasured quota" : "Fresh readings only", state.allowUnknown ? t.working : t.muted)));
  if (!snapshot) return box.child(note(t, "Waiting for quota readings.", t.working));
  let plan;
  try {
    plan = planCrew({ ...state.config, mode: state.mode, preset: state.preset }, snapshot, state.installed, { nowMs, allowUnknown: state.allowUnknown });
  } catch (error) {
    return box.child(note(t, error instanceof PickerError ? error.message : "Unable to check the crew against current quotas.", t.working));
  }
  if (!plan.seats.length) {
    box.child(row().child(note(t, plan.problem, t.working))
      .when(plan.canFallback, (el) => el.child(button(t, "uv-use-fallback", "Use fallback", (cx) => pick("mode")("fallback", cx),
        { tip: "Allow the same provider to fill multiple seats in this preview." }))));
  } else {
    for (const [i, seat] of plan.seats.entries()) {
      const model = div().min_w(0).truncate().tooltip(seat.model).child(seat.model);
      const line = h_flex().items_center().gap(6)
        .child(note(t, i ? "Reviewer " + i : "Implementer").w(66).flex_none())
        .child(div().font_medium().text_color(t.accent).flex_none().child(HARNESS[seat.provider]))
        .when(wide, (el) => el.child(model.flex_1().text_right()))
        .when(!wide, (el) => el.child(div().flex_1()))
        .when(seat.unknown, (el) => el.child(note(t, seat.reason === "stale" ? "Stale" : "Unknown", t.working).flex_none()
          .tooltip(seat.reason === "refresh failed" ? "The last quota refresh failed." : "Quota could not be verified.")));
      box.child(v_flex().px(8).py(6).gap(2).rounded(7).bg(t.raised).child(line)
        .when(!wide, (el) => el.child(model.text_size(TEXT.small).text_color(t.muted))));
    }
    const text = plan.seats.map((seat) => {
      const quota = seat.reason === "refresh failed" ? "unknown (refresh failed)" : seat.reason;
      return [seat.role, HARNESS[seat.provider], seat.model, quota].join(" · ");
    }).join("\n");
    box.child(row().child(copy("Copy plan", plan.diversity + "\n" + text))
      .child(note(t, plan.diversity, plan.diversity === "shared provider" ? t.working : t.accent))
      .when(Boolean(state.message), (e) => e.child(note(t, state.message))));
  }
  for (const [provider, reason] of new Map(plan.excluded.map((c) => [c.provider, c.reason]))) {
    box.child(note(t, HARNESS[provider] + " · " + reason));
  }
  return box;
}
