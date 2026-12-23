import { redirect } from "next/navigation";

// The landing page will live on its own domain; the app starts at the login.
export default function HomePage() {
  redirect("/login");
}
