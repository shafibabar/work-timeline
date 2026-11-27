// Loaded only for the Sub-agents checks and screenshot: waits for the page to draw, opens the Sub-agents tab and expands every card.
const t = setInterval(() => {
  const tab = document.getElementById("tab-agents");
  if (tab && !tab.disabled) { clearInterval(t); tab.click(); document.getElementById("agents-open").click(); }
}, 100);
