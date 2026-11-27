// Loaded only for the Evals screenshot: waits for the page to draw, then opens the Evals tab.
const t = setInterval(() => {
  const tab = document.getElementById("tab-evals");
  if (tab && !tab.disabled) { clearInterval(t); tab.click(); }
}, 100);
