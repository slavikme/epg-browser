import { Suspense } from "react";
import { ClientOnly } from "@/components/ClientOnly";
import { ChannelView } from "@/components/ChannelView";

export default function ChannelPage() {
  return (
    <Suspense>
      <ClientOnly>
        <ChannelView />
      </ClientOnly>
    </Suspense>
  );
}
