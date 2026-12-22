"use client";

import { useSyncExternalStore } from "react";
import { THEME_ATTRIBUTE, THEME_STORAGE_KEY } from "./themeConfig";

// Applies the stored theme while the HTML is parsed, before the first paint.
const code = `(function(){var t="light";try{if(localStorage.getItem("${THEME_STORAGE_KEY}")==="dark")t="dark"}catch(e){}document.documentElement.setAttribute("${THEME_ATTRIBUTE}",t)})()`;

const noSubscribe = () => () => {};

export default function ThemeScript() {
  // True on the server and while hydrating it. A client navigation gets false and
  // renders no tag (React never runs one there); the theme hook applies the theme.
  const fromServer = useSyncExternalStore(noSubscribe, () => false, () => true);

  return fromServer ? <script dangerouslySetInnerHTML={{ __html: code }} /> : null;
}
