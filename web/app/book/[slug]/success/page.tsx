import { SuccessView } from "./SuccessView";

interface Props {
    params: Promise<{ slug: string }>;
    searchParams: Promise<{ id?: string | string[] }>;
}

// The URL names the booking and nothing else; see bookingStore.ts.
export default async function SuccessPage({ params, searchParams }: Props) {
    const { slug } = await params;
    const { id } = await searchParams;

    return <SuccessView slug={slug} id={typeof id === "string" ? id : ""} />;
}
