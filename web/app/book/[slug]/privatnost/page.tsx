import type { Metadata } from "next";
import { PrivacyNotice } from "./PrivacyNotice";

export const metadata: Metadata = { title: "Podaci o ličnosti" };

interface Props {
  params: Promise<{ slug: string }>;
}

export default async function PrivacyPage({ params }: Props) {
  const { slug } = await params;
  return <PrivacyNotice slug={slug} />;
}
