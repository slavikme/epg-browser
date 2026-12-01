import { Suspense } from "react";
import { ClientOnly } from "@/components/ClientOnly";
import { Admin } from "@/components/Admin";

export default function AdminPage() {
  return (
    <Suspense>
      <ClientOnly>
        <Admin />
      </ClientOnly>
    </Suspense>
  );
}
