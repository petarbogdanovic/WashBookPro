import StoredThemeScript from "@/components/ThemeScript";
import { TERMINAL_THEME } from "@/lib/theme-config";

export default function ThemeScript() {
  return <StoredThemeScript config={TERMINAL_THEME} />;
}
