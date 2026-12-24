import { Component } from "@angular/core";
import { RouterLink } from "@angular/router";

@Component({
  selector: "app-portfolio",
  imports: [RouterLink],
  standalone: true,
  templateUrl: "./portfolio.html",
  styleUrl: "./portfolio.css",
})
export class PortfolioComponent {
  readonly year = new Date().getFullYear();
  readonly chromeFocus =
    "https://chromewebstore.google.com/detail/focusguard-website-access/ajgbakobnihlelegioiagfkcklnlidbi";
  readonly firefoxFocus =
    "https://addons.mozilla.org/en-US/firefox/addon/focusguard-block-websites/";
  readonly chromeRedirect =
    "https://chromewebstore.google.com/detail/url-redirect/iongaalkdhbbnebcbmlfefilipcphafd";
}
