import type { ReactNode } from "react";
import { formatCount } from "../../shared/money.js";
import { ErrorPanel } from "../components.js";

export type Basis = "broker" | "reconstructed";

export const plural = (count: number, noun: string) =>
  `${formatCount(count)} ${noun}${count === 1 ? "" : "s"}`;

export function Fact({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

export function LoadError({
  what,
  onRetry,
}: {
  what: string;
  onRetry: () => void;
}) {
  return <ErrorPanel message={`Unable to load ${what}.`} onRetry={onRetry} />;
}
