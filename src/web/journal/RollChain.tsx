import "./roll-chain.css";
import type {
  RollChain as Chain,
  RollHop,
  RollStep,
} from "../../shared/rolls.js";
import { Money, pnlClass } from "../components.js";
import { enumLabel } from "../labels.js";
import { Link } from "../navigation.js";
import { useLifecycleRollChains, useStrategyRollChain } from "./roll-api.js";
import { type Basis, Fact, LoadError, plural } from "./roll-chain-parts.js";

export { RollChainSummary, RollChainSummaryView } from "./RollChainSummary.js";

const strategyHref = (id: string) => `/strategies/${encodeURIComponent(id)}`;

/** Credit and debit are spelled out so the sign is never colour-only. */
function cashWord(value: string): string {
  if (value.startsWith("-")) return "debit";
  return /[1-9]/.test(value) ? "credit" : "even";
}

function Cash({ value, currency }: { value: string; currency: string }) {
  return (
    <span className={pnlClass(value)}>
      <Money value={value} currency={currency} delta /> {cashWord(value)}
    </span>
  );
}

function Day({ value }: { value: string | null }) {
  return value === null ? (
    <span>date unavailable</span>
  ) : (
    <time dateTime={value}>{value}</time>
  );
}

function hopDetail(hop: RollHop): string | null {
  const days = hop.daysExtended;
  const parts = [
    days === null
      ? null
      : days === 0
        ? "same expiry"
        : `${plural(Math.abs(days), "day")} ${days > 0 ? "later" : "earlier"}`,
    hop.strikeMoved === null
      ? null
      : /[1-9]/.test(hop.strikeMoved)
        ? `strike ${hop.strikeMoved.startsWith("-") ? "" : "+"}${hop.strikeMoved}`
        : "same strike",
  ].filter((part) => part !== null);
  return parts.length ? parts.join(" · ") : null;
}

function HopLine({
  hop,
  previousId,
  labels,
  currency,
}: {
  hop: RollHop;
  previousId: string | undefined;
  labels: ReadonlyMap<string, string>;
  currency: string;
}) {
  const detail = hopDetail(hop);
  const running = hop.runningPremium ?? hop.runningNet;
  return (
    <div className="roll-hop">
      <p className="roll-hop-net">
        <span className="roll-muted">
          Rolled <Day value={hop.date} />
          {hop.from === previousId
            ? ""
            : ` from ${labels.get(hop.from) ?? hop.from}`}
        </span>
        {hop.netCash === null ? (
          <span>Roll net unavailable</span>
        ) : (
          <strong>
            <Cash value={hop.netCash} currency={currency} />
          </strong>
        )}
      </p>
      {detail ? <p className="roll-muted">{detail}</p> : null}
      {running === null ? null : (
        <p className="roll-running">
          {hop.runningPremium === null ? "Rolls so far" : "Running total"}{" "}
          <Money value={running} currency={currency} delta />
        </p>
      )}
    </div>
  );
}

function Opening({ chain }: { chain: Chain }) {
  return chain.originalCredit === null ? (
    <p className="roll-muted">Opening credit unavailable</p>
  ) : (
    <p className="roll-hop-net">
      <span className="roll-muted">Opened for</span>
      <strong>
        <Cash value={chain.originalCredit} currency={chain.currency} />
      </strong>
    </p>
  );
}

function StepCard({
  chain,
  step,
  index,
  current,
  labels,
}: {
  chain: Chain;
  step: RollStep;
  index: number;
  current: boolean;
  labels: ReadonlyMap<string, string>;
}) {
  const incoming = chain.hops.filter((hop) => hop.to === step.strategyId);
  const label = labels.get(step.strategyId) ?? step.description;
  return (
    <li
      className={`roll-step${current ? " roll-step-current" : ""}`}
      aria-current={current ? "step" : undefined}
    >
      <p className="roll-step-title">
        {current ? (
          <strong>{label}</strong>
        ) : (
          <Link to={strategyHref(step.ownerId ?? step.strategyId)}>
            {label}
          </Link>
        )}
        {step.ownerId && <small> · Combined leg</small>}
        {current ? <span className="sr-only"> (this trade)</span> : null}
      </p>
      <p className="roll-muted">
        <Day value={step.openingDate} /> · {enumLabel(step.status)}
      </p>
      {incoming.length === 0 ? <Opening chain={chain} /> : null}
      {incoming.map((hop) => (
        <HopLine
          key={hop.from}
          hop={hop}
          previousId={chain.steps[index - 1]?.strategyId}
          labels={labels}
          currency={chain.currency}
        />
      ))}
    </li>
  );
}

function ChainFacts({ chain, basis }: { chain: Chain; basis: Basis }) {
  const { currency, realized } = chain;
  const missing =
    realized?.[basis === "broker" ? "brokerMissing" : "reconstructedMissing"];
  return (
    <dl className="roll-facts">
      <Fact label="Net from rolls">
        <Money value={chain.netCredit} currency={currency} delta />
        {chain.rollsPriced < chain.rolls ? (
          <small>
            {" "}
            {chain.rollsPriced} of {plural(chain.rolls, "roll")} priced
          </small>
        ) : null}
      </Fact>
      <Fact label="Original credit">
        <Money value={chain.originalCredit} currency={currency} delta />
      </Fact>
      <Fact label="Total premium">
        <Money value={chain.totalPremium} currency={currency} delta />
      </Fact>
      {realized ? (
        <Fact label="Realized result">
          <span className={pnlClass(realized[basis])}>
            <Money value={realized[basis]} currency={currency} delta />
          </span>
          {missing ? (
            <small>
              {" "}
              {missing} of {plural(chain.steps.length, "trade")}{" "}
              {missing === 1 ? "has" : "have"} no result
            </small>
          ) : null}
        </Fact>
      ) : null}
      {chain.openLegs.length ? (
        <Fact label="Still open">
          {chain.openLegs.map((leg, index) => (
            <span key={leg.strategyId}>
              {index ? ", " : ""}
              <Link
                to={strategyHref(
                  chain.steps.find((s) => s.strategyId === leg.strategyId)
                    ?.ownerId ?? leg.strategyId,
                )}
              >
                {leg.contractLabel ?? "Open trade"}
              </Link>
            </span>
          ))}
        </Fact>
      ) : null}
    </dl>
  );
}

export interface RollChainViewProps {
  /** Null renders nothing: the strategy is in no chain. */
  chain: Chain | null;
  /** Shown without a link and marked `aria-current="step"`. */
  currentStrategyId?: string | undefined;
  /** Which strategy result a closed chain reports. Defaults to broker. */
  basis?: Basis | undefined;
  heading?: string | undefined;
}

/** Step timeline for one chain: horizontal on wide screens, stacked on phones. */
export function RollChainView({
  chain,
  currentStrategyId,
  basis = "broker",
  heading = "Roll chain",
}: RollChainViewProps) {
  if (chain === null) return null;
  const labels = new Map(
    chain.steps.map((step) => [
      step.strategyId,
      step.contractLabel ?? step.description,
    ]),
  );
  return (
    <section
      className="roll-chain"
      aria-label={heading}
      data-testid="roll-chain"
    >
      <header className="roll-chain-heading">
        <h3>{heading}</h3>
        <p className="roll-muted">
          {plural(chain.rolls, "roll")} · {enumLabel(chain.status)} ·{" "}
          {chain.currency}
        </p>
      </header>
      <ol className="roll-steps">
        {chain.steps.map((step, index) => (
          <StepCard
            key={step.strategyId}
            chain={chain}
            step={step}
            index={index}
            current={(step.ownerId ?? step.strategyId) === currentStrategyId}
            labels={labels}
          />
        ))}
      </ol>
      <ChainFacts chain={chain} basis={basis} />
      {chain.cycleBroken ? (
        <p className="roll-muted">
          These roll links form a loop, so one link was ignored to put the
          trades in order.
        </p>
      ) : null}
    </section>
  );
}

export interface RollChainProps {
  strategyId: string;
  expectedBuildId?: string | null | undefined;
  basis?: Basis | undefined;
}

/** Fetches and shows the chain containing a strategy; nothing when there is none. */
export function RollChain({
  strategyId,
  expectedBuildId,
  basis,
}: RollChainProps) {
  const state = useStrategyRollChain(strategyId, expectedBuildId);
  if (state.status === "error")
    return <LoadError what="the roll chain" onRetry={state.reload} />;
  const chains =
    state.data?.chains ?? (state.data?.chain ? [state.data.chain] : []);
  return (
    <>
      {chains.map((chain) => (
        <RollChainView
          key={chain.id}
          chain={chain}
          currentStrategyId={strategyId}
          basis={basis}
        />
      ))}
    </>
  );
}

export interface LifecycleRollChainsProps {
  lifecycleId: string;
  expectedBuildId?: string | null | undefined;
  basis?: Basis | undefined;
}

/** Every chain inside a lifecycle; nothing when it has none. */
export function LifecycleRollChains({
  lifecycleId,
  expectedBuildId,
  basis,
}: LifecycleRollChainsProps) {
  const state = useLifecycleRollChains(lifecycleId, expectedBuildId);
  if (state.status === "error")
    return <LoadError what="roll chains" onRetry={state.reload} />;
  const chains = state.data?.chains ?? [];
  return (
    <>
      {chains.map((chain, index) => (
        <RollChainView
          key={chain.id}
          chain={chain}
          basis={basis}
          heading={chains.length > 1 ? `Roll chain ${index + 1}` : "Roll chain"}
        />
      ))}
    </>
  );
}
