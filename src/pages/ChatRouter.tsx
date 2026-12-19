import { lazy, Suspense } from "react";

const LegacyChat = lazy(() => import("./Chat"));

export default function ChatRouter() {
  return (
    <Suspense fallback={<div className="h-full w-full bg-(--bg)" />}>
      <LegacyChat />
    </Suspense>
  );
}
