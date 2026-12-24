import {
  Component,
  isDevMode,
  provideZonelessChangeDetection,
} from "@angular/core";
import { bootstrapApplication } from "@angular/platform-browser";
import {
  provideRouter,
  RouterLink,
  RouterLinkActive,
  RouterOutlet,
  withInMemoryScrolling,
} from "@angular/router";
import type { Routes } from "@angular/router";
import type { VideoEditorComponent } from "./editor/editor";

const routes: Routes = [
  {
    path: "",
    pathMatch: "full",
    title: "Indica Mind — Independent software",
    loadComponent: () =>
      import("./portfolio/portfolio").then((m) => m.PortfolioComponent),
  },
  {
    path: "video-editor",
    pathMatch: "full",
    title: "Indica Studio — Local Video Editor",
    loadComponent: () =>
      import("./editor/editor").then((m) => m.VideoEditorComponent),
    canDeactivate: [(component: VideoEditorComponent) => component.canLeave()],
  },
  // Bookmarks from both previous studios now open the same timeline.
  {
    path: "video-editor/whiteboard",
    redirectTo: "video-editor",
    pathMatch: "full",
  },
  {
    path: "whiteboard-video/whiteboard",
    redirectTo: "video-editor",
    pathMatch: "full",
  },
  { path: "whiteboard-video", redirectTo: "video-editor", pathMatch: "full" },
  { path: "**", redirectTo: "" },
];

@Component({
  selector: "app-root",
  imports: [RouterLink, RouterLinkActive, RouterOutlet],
  templateUrl: "./app.html",
  styleUrl: "./app.css",
})
class AppComponent {}

bootstrapApplication(AppComponent, {
  providers: [
    provideZonelessChangeDetection(),
    provideRouter(
      routes,
      withInMemoryScrolling({
        scrollPositionRestoration: "enabled",
        anchorScrolling: "enabled",
      }),
    ),
  ],
})
  .then(() => {
    if (!isDevMode() && "serviceWorker" in navigator) {
      void navigator.serviceWorker
        .register(new URL("sw.js", document.baseURI).href)
        .catch(console.warn);
    }
  })
  .catch(console.error);
