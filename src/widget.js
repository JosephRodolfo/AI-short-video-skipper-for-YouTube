/*
 * Shadow-DOM warning banner and skip toast.
 *
 * UI-only module: no detection logic, no storage. Attached to
 * globalThis.YTAI.widget.
 */
(function (root) {
  "use strict";
  const core = root.YTAI && root.YTAI.core;
  if (!core) return;

  const HOST_ID = core.WIDGET_HOST_ID;
  const SUPPORT_URL = "https://support.google.com/youtube/answer/15447836";

  const WIDGET_CSS = `
    :host { all: initial; }
    .ytai-banner, .ytai-toast {
      position: fixed;
      box-sizing: border-box;
      display: flex;
      align-items: flex-start;
      gap: 10px;
      padding: 12px 14px;
      border-radius: 12px;
      background: rgba(23, 23, 26, 0.94);
      color: #f5f5f4;
      font: 500 13px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif;
      border: 1px solid rgba(255, 255, 255, 0.14);
      box-shadow: 0 10px 30px rgba(0, 0, 0, 0.5);
      z-index: 2147483647;
      animation: ytai-in 160ms ease-out;
    }
    .ytai-banner {
      top: 72px;
      left: 16px;
      max-width: 330px;
      border-left: 4px solid #f59e0b;
    }
    .ytai-toast {
      top: 64px;
      left: 50%;
      transform: translateX(-50%);
      animation: ytai-toast-in 200ms ease-out;
    }
    .ytai-banner[hidden], .ytai-toast[hidden] { display: none !important; }
    .ytai-icon { flex: 0 0 auto; margin-top: 1px; color: #f59e0b; display: flex; }
    .ytai-icon svg { width: 18px; height: 18px; }
    .ytai-body { min-width: 0; }
    .ytai-title {
      margin: 0 0 2px;
      font-size: 13px;
      font-weight: 700;
      letter-spacing: 0.01em;
      color: #fbbf24;
    }
    .ytai-text { margin: 0; color: #d6d3d1; font-size: 12px; line-height: 1.45; }
    .ytai-link {
      display: inline-block;
      margin-top: 6px;
      color: #fcd34d;
      font-size: 12px;
      font-weight: 600;
      text-decoration: none;
    }
    .ytai-link:hover { text-decoration: underline; }
    .ytai-close {
      all: unset;
      flex: 0 0 auto;
      cursor: pointer;
      width: 20px;
      height: 20px;
      display: flex;
      align-items: center;
      justify-content: center;
      border-radius: 6px;
      color: #a8a29e;
      font: 400 16px/1 system-ui, sans-serif;
    }
    .ytai-close:hover { background: rgba(255, 255, 255, 0.1); color: #fff; }
    .ytai-close:focus-visible { outline: 2px solid #fbbf24; }
    .ytai-toast-icon {
      flex: 0 0 auto;
      width: 22px;
      height: 22px;
      border-radius: 50%;
      display: flex;
      align-items: center;
      justify-content: center;
      background: rgba(245, 158, 11, 0.16);
      color: #fbbf24;
      font-size: 13px;
    }
    .ytai-toast-title { font-size: 13px; font-weight: 700; color: #f5f5f4; }
    .ytai-toast-sub { font-size: 11px; color: #a8a29e; margin-top: 1px; }
    @keyframes ytai-in {
      from { opacity: 0; transform: translateY(-6px); }
      to   { opacity: 1; transform: translateY(0); }
    }
    @keyframes ytai-toast-in {
      from { opacity: 0; transform: translate(-50%, -8px); }
      to   { opacity: 1; transform: translate(-50%, 0); }
    }
    @media (max-width: 640px) {
      .ytai-banner { top: 64px; left: 8px; right: 8px; max-width: none; }
    }
  `;

  let shadow = null;
  let bannerEl = null;
  let toastEl = null;
  let toastTimer = 0;
  let dismissHandler = null;

  function makeElement(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function makeWarningIcon() {
    const wrapper = makeElement("span", "ytai-icon");
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("aria-hidden", "true");

    const triangle = document.createElementNS(NS, "path");
    triangle.setAttribute(
      "d",
      "M12 3.2 21 19a1.6 1.6 0 0 1-1.4 2.4H4.4A1.6 1.6 0 0 1 3 19L12 3.2Z"
    );
    triangle.setAttribute("fill", "currentColor");
    triangle.setAttribute("opacity", "0.22");

    const mark = document.createElementNS(NS, "path");
    mark.setAttribute("d", "M12 8.4v5.2M12 17.1v.2");
    mark.setAttribute("stroke", "currentColor");
    mark.setAttribute("stroke-width", "2");
    mark.setAttribute("stroke-linecap", "round");

    svg.append(triangle, mark);
    wrapper.appendChild(svg);
    return wrapper;
  }

  function ensureWidget() {
    let host = document.getElementById(HOST_ID);
    if (!host) {
      host = document.createElement("div");
      host.id = HOST_ID;
      host.style.position = "fixed";
      host.style.top = "0";
      host.style.left = "0";
      host.style.width = "0";
      host.style.height = "0";
      host.style.zIndex = "2147483647";
      (document.body || document.documentElement).appendChild(host);

      shadow = host.attachShadow({ mode: "open" });

      try {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(WIDGET_CSS);
        shadow.adoptedStyleSheets = [sheet];
      } catch {
        const style = document.createElement("style");
        style.textContent = WIDGET_CSS;
        shadow.appendChild(style);
      }

      const bannerBody = makeElement("div", "ytai-body");
      bannerBody.appendChild(makeElement("p", "ytai-title", "Made with AI"));
      bannerBody.appendChild(
        makeElement("p", "ytai-text", "YouTube labels this video as AI-generated or altered.")
      );

      const learnMore = makeElement("a", "ytai-link", "What this label means");
      learnMore.href = SUPPORT_URL;
      learnMore.target = "_blank";
      learnMore.rel = "noopener noreferrer";
      bannerBody.appendChild(learnMore);

      const closeButton = makeElement("button", "ytai-close", "\u2715");
      closeButton.type = "button";
      closeButton.setAttribute("aria-label", "Dismiss");
      closeButton.addEventListener("click", () => {
        if (dismissHandler) dismissHandler();
      });

      bannerEl = makeElement("div", "ytai-banner");
      bannerEl.setAttribute("role", "status");
      bannerEl.hidden = true;
      bannerEl.append(makeWarningIcon(), bannerBody, closeButton);

      const toastBody = makeElement("div");
      toastBody.appendChild(makeElement("div", "ytai-toast-title", "AI-labeled Short skipped"));
      toastBody.appendChild(
        makeElement("div", "ytai-toast-sub", "YouTube marked it \u201CMade with AI\u201D")
      );

      toastEl = makeElement("div", "ytai-toast");
      toastEl.setAttribute("role", "status");
      toastEl.hidden = true;
      toastEl.append(makeElement("span", "ytai-toast-icon", "\u26A0"), toastBody);

      shadow.append(bannerEl, toastEl);
    } else {
      shadow = shadow || host.shadowRoot;
      if (shadow) {
        bannerEl = bannerEl || shadow.querySelector(".ytai-banner");
        toastEl = toastEl || shadow.querySelector(".ytai-toast");
      }
    }
    return shadow;
  }

  function showBanner({ anchorEl, isShorts, onDismiss } = {}) {
    ensureWidget();
    if (!bannerEl) return;
    dismissHandler = onDismiss || null;

    try {
      const rect = anchorEl ? anchorEl.getBoundingClientRect() : null;
      if (rect && rect.width > 0 && !isShorts) {
        bannerEl.style.top = `${Math.max(64, Math.min(rect.top, window.innerHeight - 140))}px`;
      } else {
        bannerEl.style.top = "";
      }
    } catch {
      /* ignore */
    }

    bannerEl.hidden = false;
  }

  function hideBanner() {
    if (bannerEl) bannerEl.hidden = true;
  }

  function showToast() {
    ensureWidget();
    if (!toastEl) return;
    toastEl.hidden = false;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      if (toastEl) toastEl.hidden = true;
    }, 2400);
  }

  root.YTAI.widget = { showBanner, hideBanner, showToast };
})(typeof globalThis !== "undefined" ? globalThis : this);
