// Titian "Buy USDC" widget. On any page:
//   <script src="https://titian-orbit.vercel.app/embed.js" data-amount="10" data-account="G…"></script>
// renders a button where the tag is; it opens Titian's buy flow in an overlay. When the escrow
// releases the USDC the button fires a "titian:settled" DOM event, detail = { intentId, amount, account, hash }.
(function () {
  var me = document.currentScript;
  if (!me) return;
  var origin = new URL(me.src).origin;
  var q = new URLSearchParams();
  if (me.dataset.amount) q.set("amount", me.dataset.amount);
  if (me.dataset.account) q.set("account", me.dataset.account);
  var btn = document.createElement("button");
  btn.type = "button";
  btn.textContent = me.dataset.label || "Buy USDC with a bank transfer";
  btn.style.cssText = "font:600 15px system-ui,sans-serif;padding:10px 18px;border-radius:10px;border:0;background:#0f766e;color:#fff;cursor:pointer";
  me.insertAdjacentElement("afterend", btn);
  var overlay = null;
  function close() { if (overlay) { overlay.remove(); overlay = null; } }
  btn.addEventListener("click", function () {
    if (overlay) return;
    overlay = document.createElement("div");
    overlay.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:2147483647;display:flex;align-items:center;justify-content:center";
    overlay.addEventListener("click", function (e) { if (e.target === overlay) close(); });
    var box = document.createElement("div");
    box.style.cssText = "position:relative;width:min(560px,96vw);height:min(820px,92vh);background:#fff;border-radius:14px;overflow:hidden";
    var x = document.createElement("button");
    x.type = "button"; x.textContent = "\u00d7"; x.setAttribute("aria-label", "Close");
    x.style.cssText = "position:absolute;top:6px;right:10px;font:24px system-ui;background:none;border:0;cursor:pointer;z-index:1";
    x.addEventListener("click", close);
    var f = document.createElement("iframe");
    f.src = origin + "/embed?" + q.toString();
    f.title = "Buy USDC";
    f.allow = "publickey-credentials-get *; publickey-credentials-create *; clipboard-write";
    f.style.cssText = "width:100%;height:100%;border:0";
    box.appendChild(x); box.appendChild(f); overlay.appendChild(box);
    document.body.appendChild(overlay);
  });
  window.addEventListener("message", function (e) {
    if (e.origin !== origin || !e.data || e.data.type !== "titian:settled") return;
    btn.dispatchEvent(new CustomEvent("titian:settled", { detail: e.data, bubbles: true }));
  });
})();
