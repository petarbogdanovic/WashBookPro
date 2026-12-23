"use client";

import { useSyncExternalStore } from "react";
import type { ThemeConfig } from "@/lib/theme-config";

const noSubscribe = () => () => {};

export default function ThemeScript({ config: { storageKey, attribute } }: { config: ThemeConfig }) {
  // True on the server and while hydrating it. A client navigation gets false and
  // renders no tag (React never runs one there); the theme hook applies the theme.
  const fromServer = useSyncExternalStore(noSubscribe, () => false, () => true);
  // Applies the stored theme while the HTML is parsed, before the first paint.
  const code = `(function(){var t="light";try{if(localStorage.getItem("${storageKey}")==="dark")t="dark"}catch(e){}document.documentElement.setAttribute("${attribute}",t)})()`;

  return fromServer ? <script dangerouslySetInnerHTML={{ __html: code }} /> : null;
}
