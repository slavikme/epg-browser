import { Suspense } from "react";
import { ClientOnly } from "@/components/ClientOnly";
import { LogoManager } from "@/components/LogoManager";

export default function LogoPage() {
  return (
    <Suspense>
      <ClientOnly>
        <LogoManager />
      </ClientOnly>
    </Suspense>
  );
}
