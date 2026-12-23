import { Component, provideZonelessChangeDetection } from "@angular/core";
import { bootstrapApplication } from "@angular/platform-browser";

@Component({
  selector: "app-root",
  standalone: true,
  templateUrl: "./app.html",
})
class AppComponent {
  readonly year = new Date().getFullYear();
  readonly chromeFocus =
    "https://chromewebstore.google.com/detail/focusguard-website-access/ajgbakobnihlelegioiagfkcklnlidbi";
  readonly firefoxFocus =
    "https://addons.mozilla.org/en-US/firefox/addon/focusguard-block-websites/";
  readonly chromeRedirect =
    "https://chromewebstore.google.com/detail/url-redirect/iongaalkdhbbnebcbmlfefilipcphafd";
}

bootstrapApplication(AppComponent, {
  providers: [provideZonelessChangeDetection()],
}).catch(console.error);
