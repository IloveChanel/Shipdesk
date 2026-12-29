import original from "./worker.js";
import { shipCheckout } from "./ship-checkout.mjs";
import { withLicenseControls } from "./license-checkout-ui.mjs";
export default withLicenseControls({ ...original, async fetch(request, env, ctx) {
  if(request.method==="GET"&&new URL(request.url).pathname==="/success")return shipCheckout(request,env);
  return original.fetch(request,env,ctx);
}}, "ShipDesk", ["/success"]);
