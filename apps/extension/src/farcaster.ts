import { FARCASTER_SITE } from "./farcaster-site.ts";
import { payButtonFor, watchPage } from "./pay-button.ts";

/**
 * Fazer on farcaster.xyz: a Pay button on a profile, in the row with its photo, where Farcaster puts
 * Follow (farcaster-site.ts). It opens Chrome's side panel beside the profile, where the Fazer website
 * takes the payment, the same as the Pay button on X. The extension holds no wallet, keys or money, and
 * the username it reads from the page is only a hint: the website reads the account's FID from
 * Farcaster's name registry.
 */

const pay = payButtonFor(FARCASTER_SITE, teardown);
const page = watchPage(pay.place);

function teardown(): void {
  page.stop();
  document.removeEventListener("load", page.schedule, true);
  pay.teardown();
}

// A profile photo that loads after its row was drawn gives the row its size without changing the page.
document.addEventListener("load", page.schedule, true);
pay.place();
