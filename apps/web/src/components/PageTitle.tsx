import { cn } from "../lib/cn";

/** The page title: shown in the desk bar; below 1024 px only screen readers get it. */
export function PageTitle({ visible }: { visible: boolean }) {
  return (
    <h1 id="page-title" className={cn(visible ? "text-md font-normal text-bar-muted" : "sr-only")}>
      Responder queue
    </h1>
  );
}
