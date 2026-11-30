import { Suspense } from "react";
import { ClientOnly } from "@/components/ClientOnly";
import { Guide } from "@/components/Guide";

export default function Home() {
  return (
    <Suspense>
      <ClientOnly>
        <Guide />
      </ClientOnly>
    </Suspense>
  );
}
