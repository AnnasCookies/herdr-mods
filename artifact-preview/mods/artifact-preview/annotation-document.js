import { fonts, validateStyle } from "./annotation-model.js";

const MAX_RUN = 16384;
const MAX_EDITS = 200;

// Direct editing is limited to an offline rendering. Never put the supplied markup, its scripts
// or arbitrary styles in the editor's own document. The same restrictions travel with a copy.
const POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";
const ELEMENTS = new Set(
  (
    "a abbr address article aside b bdi bdo blockquote br caption cite code col colgroup dd del details dfn div dl dt em " +
    "figcaption figure footer h1 h2 h3 h4 h5 h6 header hgroup hr i img ins kbd label li main mark nav ol p picture pre q " +
    "rp rt ruby s samp section small span strong sub summary sup table tbody td tfoot th thead time tr u ul var wbr"
  ).split(" "),
);
const ATTRIBUTES = new Set(
  "id class lang dir hidden open colspan rowspan span start width height align alt".split(" "),
);
const DISCARD = new Set(
  "base link meta script noscript iframe object embed audio video template textarea title canvas".split(" "),
);
const IMAGE = /^data:image\/(?:png|jpeg|gif|webp|avif|bmp);base64,[\da-z+/=\s]+$/i;
const EDIT_CSS = `
  html { overflow:hidden!important }
  *,*::before,*::after { animation:none!important; transition:none!important }
  [contenteditable] { cursor:text!important; user-select:text!important; pointer-events:auto!important }
  [contenteditable]:hover { outline:1px dashed #3a8ef7!important; outline-offset:2px!important }
  [data-active] { outline:2px solid #3a8ef7!important; outline-offset:3px!important }
  [contenteditable]:empty { display:inline-block; min-width:1ch; min-height:1em }
`;

// Parse without attaching the stylesheet. Keep layout, typography, gradients and media queries,
// but no imports, font sources, generated URLs or cursor images. The CSP is a second boundary.
function declarations(style) {
  const kept = [];
  for (const key of style) {
    const value = style.getPropertyValue(key);
    if (/\\|[<>@{}]|\/\*|(?:url|image(?:-set)?|src|paint|expression|attr)\s*\(/i.test(key + ":" + value)) continue;
    kept.push(key + ":" + value + (style.getPropertyPriority(key) ? "!important" : ""));
  }
  return kept.join(";");
}

function stylesheet(text) {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(text);
  function render(rules) {
    const safe = [];
    for (const rule of rules) {
      if (rule.type === CSSRule.STYLE_RULE) {
        safe.push(rule.selectorText + "{" + declarations(rule.style) + "}");
      } else if (rule.type === CSSRule.MEDIA_RULE) {
        safe.push("@media " + rule.conditionText + "{" + render(rule.cssRules) + "}");
      }
    }
    return safe.join("\n");
  }
  // A style element is raw text when the exported HTML is parsed again.
  return render(sheet.cssRules).replaceAll("<", "\\3c ");
}

function attributes(source, target) {
  for (const { name, value } of source.attributes) {
    if (ATTRIBUTES.has(name)) target.setAttribute(name, value);
    else if (name === "style") target.setAttribute("style", declarations(source.style));
    else if (name === "src" && source.localName === "img" && IMAGE.test(value)) target.setAttribute("src", value);
  }
}

function offlineDocument(source) {
  // A document without a browsing context neither runs scripts nor fetches pending resources.
  // Copy allowed nodes into a separate tree so no original event handlers or custom elements survive.
  const input = document.implementation.createHTMLDocument("");
  input.documentElement.innerHTML = String(source);
  const output = document.implementation.createHTMLDocument("");
  output.head.replaceChildren();
  const meta = (attrs) => {
    const tag = output.createElement("meta");
    for (const [key, value] of Object.entries(attrs)) tag.setAttribute(key, value);
    output.head.append(tag);
  };
  meta({ charset: "utf-8" });
  meta({ "http-equiv": "Content-Security-Policy", content: POLICY });
  meta({ name: "referrer", content: "no-referrer" });
  for (const tag of input.querySelectorAll("style")) {
    const style = output.createElement("style");
    style.textContent = stylesheet(tag.textContent);
    if (tag.media) style.media = tag.media;
    output.head.append(style);
  }
  function copy(parent, into) {
    for (const child of parent.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        into.append(child.data);
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE || child.namespaceURI !== "http://www.w3.org/1999/xhtml") continue;
      const name = child.localName;
      if (name === "style" || DISCARD.has(name)) continue;
      if (!ELEMENTS.has(name)) {
        copy(child, into);
        continue;
      }
      const safe = output.createElement(name);
      attributes(child, safe);
      into.append(safe);
      copy(child, safe);
    }
  }
  if (input.body) {
    attributes(input.body, output.body);
    copy(input.body, output.body);
  }
  return "<!doctype html>" + output.documentElement.outerHTML;
}

// A run is a single text node. Wrapping only mixed content lets a paragraph and an inline
// emphasis inside it remain separately editable, without flattening the paragraph's children.
function textRuns(doc) {
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) if (walker.currentNode.data.trim()) nodes.push(walker.currentNode);
  const runs = new Map();
  for (const text of nodes) {
    const id = "text-" + runs.size;
    let el = text.parentElement;
    if (el === doc.body || el.childNodes.length !== 1) {
      el = doc.createElement("span");
      el.setAttribute("data-wrapper", "");
      text.replaceWith(el);
      el.append(text);
    }
    el.setAttribute("data-run", id);
    runs.set(id, { el, id, before: text.data, after: text.data, style: {} });
  }
  return runs;
}

function block(el) {
  const win = el.ownerDocument.defaultView;
  while (
    el.parentElement &&
    el !== el.ownerDocument.body &&
    ["inline", "contents"].includes(win.getComputedStyle(el).display)
  )
    el = el.parentElement;
  return el;
}

function setStyle(run, key, value) {
  // Apply the same validation to toolbar actions and restored edits.
  try {
    validateStyle({ [key]: value });
  } catch {
    return false;
  }
  const el = key === "textAlign" ? block(run.el) : run.el;
  const prop = key.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
  el.style.setProperty(prop, value, "important");
  run.style[key] = value;
  return true;
}

function selection(run) {
  const css = run.el.ownerDocument.defaultView.getComputedStyle(run.el);
  const font = css.fontFamily.split(",")[0].trim().replace(/["']/g, "");
  const rgb = css.color.match(/\d+/g);
  const color =
    rgb?.length >= 3
      ? "#" +
        rgb
          .slice(0, 3)
          .map((c) => Number(c).toString(16).padStart(2, "0"))
          .join("")
      : "#000000";
  const style = {
    fontFamily: fonts.includes(font) ? font : "system-ui",
    fontSize: Math.round(parseFloat(css.fontSize)) + "px",
    fontWeight: Number(css.fontWeight) >= 600 ? "700" : "400",
    fontStyle: css.fontStyle === "italic" ? "italic" : "normal",
    textDecoration: css.textDecorationLine.includes("underline") ? "underline" : "none",
    color,
    textAlign: ["left", "center", "right"].includes(css.textAlign) ? css.textAlign : "left",
  };
  return { id: run.id, text: run.el.textContent, style };
}

async function loadFrame(iframe, markup) {
  iframe.setAttribute("sandbox", "allow-same-origin");
  iframe.setAttribute("referrerpolicy", "no-referrer");
  iframe.setAttribute("title", "Offline HTML document");
  await new Promise((resolve, reject) => {
    const clear = () => {
      window.clearTimeout(timer);
      iframe.removeEventListener("load", loaded);
    };
    const loaded = () => {
      if (iframe.contentDocument?.URL !== "about:srcdoc") return;
      clear();
      resolve();
    };
    const timer = window.setTimeout(() => {
      clear();
      reject(new Error("The editable HTML view did not load."));
    }, 10000);
    iframe.addEventListener("load", loaded);
    iframe.srcdoc = markup;
  });
}

/** Mount in an attached frame. The caller positions the drawing surface and scales the frame. */
export async function mountDocument(
  iframe,
  source,
  { width = 1280, edits = [], onChange = () => {}, onSize = () => {}, onSelect = () => {}, onError = () => {} } = {},
) {
  iframe.style.width = width + "px";
  await loadFrame(iframe, offlineDocument(source));
  const doc = iframe.contentDocument;
  const css = doc.createElement("style");
  css.textContent = EDIT_CSS;
  css.setAttribute("data-editor", "");
  doc.head.append(css);
  const runs = textRuns(doc);
  let active = null;
  let editing = false;
  let previousHeight = 0;
  let sizeFrame = 0;

  function measure() {
    cancelAnimationFrame(sizeFrame);
    sizeFrame = 0;
    // Reset the viewport before measuring. Otherwise scrollHeight can grow but never shrink.
    iframe.style.height = "200px";
    const height = Math.max(200, doc.body.scrollHeight, doc.documentElement.scrollHeight);
    iframe.style.height = height + "px";
    if (height !== previousHeight) {
      previousHeight = height;
      onSize({ width, height });
    }
  }
  function resize() {
    if (!sizeFrame) sizeFrame = requestAnimationFrame(measure);
  }
  function changes() {
    const list = [];
    for (const run of runs.values()) {
      if (run.before !== run.after || Object.keys(run.style).length) {
        list.push({ id: run.id, before: run.before, after: run.after, style: { ...run.style } });
      }
    }
    return list;
  }
  function canEdit(run) {
    if (run.before.length > MAX_RUN) {
      onError("This text block exceeds the 16,384-character editing limit.");
      return false;
    }
    if (run.before === run.after && !Object.keys(run.style).length && changes().length >= MAX_EDITS) {
      onError("This document already has 200 text edits. Undo an edit first.");
      return false;
    }
    return true;
  }
  function commit() {
    if (!active) return;
    const text = active.el.childElementCount ? active.el.innerText : active.el.textContent;
    if (active.el.childElementCount) active.el.textContent = text;
    if (text === active.after) return;
    if (text.length > MAX_RUN || !canEdit(active)) {
      active.el.textContent = active.after;
      if (text.length > MAX_RUN) onError("The text exceeded 16,384 characters. The previous version was restored.");
      resize();
      return;
    }
    active.after = text;
    resize();
    onChange(changes());
  }
  function select(run) {
    if (run === active) return;
    commit();
    active?.el.removeAttribute("data-active");
    active = run;
    if (run) run.el.setAttribute("data-active", "");
    onSelect(run ? selection(run) : null);
  }
  function finish() {
    if (!active) return;
    active.el.blur();
    select(null);
  }
  function setEditing(value) {
    if (editing === Boolean(value)) return;
    editing = Boolean(value);
    if (!editing) finish();
    for (const { el } of runs.values()) {
      if (editing) el.setAttribute("contenteditable", "plaintext-only");
      else el.removeAttribute("contenteditable");
    }
  }

  for (const edit of edits) {
    const run = runs.get(edit.id);
    if (!run || run.before !== edit.before || typeof edit.after !== "string") continue;
    run.after = run.el.textContent = edit.after;
    for (const [key, value] of Object.entries(edit.style ?? {})) setStyle(run, key, value);
  }

  const controller = new AbortController();
  const listen = (type, handler) => doc.addEventListener(type, handler, { signal: controller.signal, capture: true });
  listen("focusin", (e) => {
    if (!editing) return;
    const run = runs.get(e.target.getAttribute?.("data-run"));
    if (run && !canEdit(run)) {
      run.el.blur();
      select(null);
      return;
    }
    select(run ?? null);
  });
  listen("pointerdown", (e) => {
    if (!e.target.closest?.("[data-run]")) finish();
  });
  listen("focusout", (e) => {
    if (active?.el === e.target) commit();
  });
  listen("beforeinput", (e) => {
    if (!active || e.target !== active.el || e.inputType.startsWith("format")) e.preventDefault();
  });
  listen("input", resize);
  listen("click", (e) => {
    if (e.target.closest?.("a,summary")) e.preventDefault();
  });
  listen("drop", (e) => e.preventDefault());
  listen("keydown", (e) => {
    if (!active || e.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      active.el.textContent = active.after;
      finish();
      resize();
    } else if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      finish();
    }
  });
  listen("paste", (e) => {
    e.preventDefault();
    if (!active || !editing || e.target !== active.el) return;
    const text = e.clipboardData?.getData("text/plain");
    if (!text) return;
    if (text.length > MAX_RUN) {
      onError("Paste at most 16,384 characters in one text block.");
      return;
    }
    if (!doc.execCommand("insertText", false, text)) onError("Could not paste into the selected text.");
  });

  measure();
  return {
    setEditing,
    finish,
    format(key, value) {
      if (!active || !editing) return false;
      commit();
      if (!canEdit(active) || !setStyle(active, key, value)) return false;
      // Alignment belongs to the enclosing block. Only its latest change should survive
      // a remount, regardless of which nested run the person selected last.
      if (key === "textAlign") {
        const container = block(active.el);
        for (const run of runs.values()) {
          if (run !== active && run.style.textAlign && block(run.el) === container) delete run.style.textAlign;
        }
      }
      resize();
      onChange(changes());
      onSelect(selection(active));
      return true;
    },
    exportHTML() {
      commit();
      const root = doc.documentElement.cloneNode(true);
      root.querySelector("[data-editor]").remove();
      for (const el of root.querySelectorAll("[data-run]")) {
        if (el.hasAttribute("data-wrapper") && !el.hasAttribute("style")) el.replaceWith(el.textContent);
        else
          for (const name of ["contenteditable", "data-active", "data-run", "data-wrapper"]) el.removeAttribute(name);
      }
      return "<!doctype html>" + root.outerHTML;
    },
    destroy() {
      controller.abort();
      cancelAnimationFrame(sizeFrame);
      active = null;
    },
  };
}
