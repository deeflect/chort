// Umami AI-referrer + entry-path attribution & catch-all click tracking (cookieless sessionStorage).
(function () {
  if (window.__umamiBound) return;
  window.__umamiBound = 1;
  var AI = [
    [/chatgpt\.com|chat\.openai\.com/i, "chatgpt"],
    [/perplexity\.ai/i, "perplexity"],
    [/claude\.ai/i, "claude"],
    [/gemini\.google\.com/i, "gemini"],
    [/copilot\.microsoft\.com/i, "copilot"],
    [/grok\.com|x\.ai/i, "grok"],
    [/you\.com/i, "you"],
    [/phind\.com/i, "phind"]
  ];
  function getCtx() {
    try { var raw = sessionStorage.getItem("_u_ctx"); if (raw) return JSON.parse(raw); } catch (_) {}
    var q = new URLSearchParams(location.search), utm = q.get("utm_source") || "", ref = "";
    try { if (document.referrer) ref = new URL(document.referrer).hostname.replace(/^www\./, ""); } catch (_) {}
    if (ref && ref === location.hostname.replace(/^www\./, "")) ref = "";
    var probe = utm + " " + ref, ai = "";
    for (var i = 0; i < AI.length; i++) { if (AI[i][0].test(probe)) { ai = AI[i][1]; break; } }
    var ctx = { src: ai || utm || ref || "direct", ai: ai, entry: location.pathname };
    try { sessionStorage.setItem("_u_ctx", JSON.stringify(ctx)); } catch (_) {}
    if (ai) {
      var send = function () { if (window.umami) umami.track("ai_visit", { source: ai, entry: ctx.entry }); };
      if (window.umami) send(); else window.addEventListener("load", send, { once: true });
    }
    return ctx;
  }
  var ctx = getCtx();
  function attr(action) {
    if (!window.umami) return;
    if (ctx.ai || /^\/(guides|alternatives|articles|pricing)(\/|$)/.test(ctx.entry))
      umami.track("attribution", { action: action, source: ctx.src, ai: ctx.ai || "none", entry: ctx.entry });
  }
  document.addEventListener("click", function (e) {
    var el = e.target.closest && e.target.closest("[data-umami-event], a[href]");
    if (!el || !window.umami) return;
    var tagged = el.closest("[data-umami-event]");
    if (tagged) {
      var ev = tagged.getAttribute("data-umami-event");
      if (/^(buy|download|cta|signup|book_call|contact)$/.test(ev)) attr(ev);
      return;
    }
    var a = el.closest("a[href]");
    if (!a) return;
    var u; try { u = new URL(a.href, location.href); } catch (_) { return; }
    if (u.protocol === "mailto:") { attr("contact"); return umami.track("contact", { method: "email" }); }
    if (/\.(dmg|zip|pkg|exe|msi|appimage|deb|rpm|gz)$/i.test(u.pathname) || u.pathname.indexOf("/releases/download/") !== -1) {
      attr("download");
      return umami.track("download", { file: u.pathname.split("/").pop() });
    }
    if (u.host && u.host !== location.host) umami.track("outbound", { host: u.host });
  });
})();
