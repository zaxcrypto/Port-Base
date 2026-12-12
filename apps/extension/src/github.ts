import { GITHUB_SITE } from "./github-site.ts";
import { payButtonFor, watchPage } from "./pay-button.ts";

/**
 * Fazer on github.com: a Pay button in a profile's sidebar, beside Follow (github-site.ts). It opens
 * Chrome's side panel beside the profile, where the Fazer website takes the payment, as on X. The
 * extension holds no wallet, keys or money, and the username it reads from the page is only a hint: the
 * website reads the account's ID from GitHub.
 */

const pay = payButtonFor(GITHUB_SITE, teardown);
const page = watchPage(pay.place);

function teardown(): void {
  page.stop();
  pay.teardown();
}

pay.place();
