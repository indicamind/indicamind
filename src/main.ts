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
import type { WhiteboardComponent } from "./whiteboard/app";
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
  {
    path: "video-editor/whiteboard",
    title: "Whiteboard & Cutter · Indica Studio",
    loadComponent: () =>
      import("./whiteboard/app").then((m) => m.WhiteboardComponent),
    canDeactivate: [(component: WhiteboardComponent) => component.canLeave()],
  },
  { path: "whiteboard-video", pathMatch: "prefix", redirectTo: "video-editor" },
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
