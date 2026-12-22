// On titian-orbit.vercel.app: tells the page the extension is here, and opens the prover for an order it names.
// Only an order number crosses over, in one direction.
document.documentElement.dataset.titianProver = "1";
addEventListener("message", (e) => {
  if (e.source === window && e.origin === location.origin && e.data?.type === "titian:prove") chrome.runtime.sendMessage({ order: Number(e.data.order) });
});
