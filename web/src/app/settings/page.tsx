import { Suspense } from "react";
import { ClientOnly } from "@/components/ClientOnly";
import { Settings } from "@/components/Settings";

export default function SettingsPage() {
  return (
    <Suspense>
      <ClientOnly>
        <Settings />
      </ClientOnly>
    </Suspense>
  );
}
