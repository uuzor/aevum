"use client";

/**
 * Earn: the vault, in the tab where savings used to be.
 *
 * Every number on this screen is read from the vault contract on the network
 * shown at the top. Nothing is a projection: the rate is the venue's own supply
 * rate, the balance is the shares the account holds valued at the vault's price
 * per share, and an empty vault says so instead of showing a plausible zero.
 */
import { Asset } from "@stellar/stellar-sdk";
import { useState } from "react";
import { formatAmount } from "@/aevum/money";
import { networkConfig, useStellarNetwork } from "@/aevum/network";
import { useVault } from "@/aevum/queries/useVault";
import { useCavosAdapter } from "@/aevum/wallet/useCavosAdapter";
import { ArrowDownLeft, ArrowUpRight } from "@/components/pay/icons";
import { VaultSheet, type VaultMode } from "@/components/pay/VaultSheet";

/** Venue rates are annual, 7dp. */
const percent = (rate: bigint) => `${(Number(rate) / 1e5).toFixed(2)}%`;

const PRICE_SCALE = 10n ** 12n;

/** One share is worth this much underlying. An empty vault prices at par. */
function priceLabel(price: bigint, totalShares: bigint): string {
  if (totalShares === 0n) return "1.000000";
  return (Number(price) / Number(PRICE_SCALE)).toFixed(6);
}

export default function EarnPage() {
  const net = networkConfig(useStellarNetwork());
  const { address, isAuthenticated, openModal } = useCavosAdapter();
  const vault = useVault(address);
  const [mode, setMode] = useState<VaultMode | null>(null);

  const nativeSac = Asset.native().contractId(net.networkPassphrase);
  const usdcSac = new Asset(net.usdc.code, net.usdc.issuer).contractId(net.networkPassphrase);
  const tokenCode =
    vault.data === undefined
      ? "XLM"
      : vault.data.token === nativeSac
        ? "XLM"
        : vault.data.token === usdcSac
          ? net.usdc.code
          : "vault token";

  const position = vault.data?.position ?? null;
  const totalShares = vault.data?.totalShares ?? 0n;
  const share =
    position !== null && totalShares > 0n ? (Number(position.shares) / Number(totalShares)) * 100 : 0;
  const bestApr =
    vault.data?.aprs.reduce<bigint | null>(
      (best, apr) => (apr === null ? best : best === null || apr > best ? apr : best),
      null,
    ) ?? null;

  if (net.vault === null) {
    return (
      <>
        <div className="pay-page-title">
          <h1>Earn</h1>
          <p className="pay-sub" style={{ marginTop: 6 }}>
            Put money to work while it waits.
          </p>
        </div>
        <section className="pay-card" aria-label="No vault on this network">
          <div className="pay-eyebrow">Not configured</div>
          <p className="pay-sub" style={{ marginTop: 8 }}>
            There is no vault deployed on Stellar {net.label}, so there is nothing to deposit into. Set{" "}
            <span className="pay-kbd">NEXT_PUBLIC_VAULT_ADDRESS</span> to a vault contract id to turn this tab on.
          </p>
        </section>
      </>
    );
  }

  return (
    <>
      <div className="pay-page-title">
        <h1>Earn</h1>
        <p className="pay-sub" style={{ marginTop: 6 }}>
          Deposit {tokenCode} and the vault lends it out. Your share of the vault grows as the interest comes in.
        </p>
      </div>

      <section className="pay-card" aria-label="Your vault position">
        <div className="pay-eyebrow">Your position</div>
        <div className="pay-amt" style={{ overflow: "visible", height: "auto" }}>
          <span>{vault.isPending || position === null ? "—" : formatAmount(position.assets)}</span>
          <span className="tick">{tokenCode}</span>
        </div>
        <p className="pay-sub" style={{ marginTop: 6 }}>
          {!isAuthenticated
            ? "Sign in to see your position and deposit."
            : vault.isError
              ? "Couldn't read the vault from Soroban RPC. That is a network problem, not an empty position."
              : vault.isPending
                ? "Reading the vault…"
                : position === null || position.shares === 0n
                  ? "Nothing in the vault yet. Deposit to start earning."
                  : `${position.shares.toLocaleString("en-US")} shares · ${share.toFixed(2)}% of the vault`}
        </p>

        {!isAuthenticated ? (
          <div className="pay-acts">
            <button
              type="button"
              className="pay-btn blue"
              style={{ gridColumn: "1 / -1" }}
              onClick={() => openModal()}
            >
              Sign in
            </button>
          </div>
        ) : (
          <div className="pay-acts">
            <button
              type="button"
              className="pay-btn blue"
              disabled={vault.isPending}
              onClick={() => setMode("deposit")}
            >
              <ArrowDownLeft size={16} />
              Deposit
            </button>
            <button
              type="button"
              className="pay-btn dark"
              disabled={vault.isPending || position === null || position.shares === 0n}
              onClick={() => setMode("withdraw")}
            >
              <ArrowUpRight size={16} />
              Withdraw
            </button>
          </div>
        )}
      </section>

      <section className="pay-card" aria-label="The vault">
        <div className="pay-sec-head">
          <h2>The vault</h2>
        </div>
        <div className="pay-details" style={{ marginTop: 0, paddingTop: 0, borderTop: 0 }}>
          <div className="d-row">
            <span>Target rate</span>
            <b>{bestApr === null ? "—" : percent(bestApr)}</b>
          </div>
          <div className="d-row">
            <span>Price per share</span>
            <b>
              {vault.data === undefined
                ? "—"
                : `${priceLabel(vault.data.pricePerShare, vault.data.totalShares)} ${tokenCode}`}
            </b>
          </div>
          <div className="d-row">
            <span>Total supplied</span>
            <b>{vault.data === undefined ? "—" : `${formatAmount(vault.data.totalAssets)} ${tokenCode}`}</b>
          </div>
          <div className="d-row">
            <span>Held in</span>
            <b>Yield vault (on-chain)</b>
          </div>
          <div className="d-row">
            <span>Network</span>
            <b>Stellar {net.label}</b>
          </div>
        </div>
      </section>

      <section className="pay-card" aria-label="Where the money goes">
        <div className="pay-sec-head">
          <h2>Where it goes</h2>
        </div>
        {vault.data === undefined ? (
          <p className="pay-sub">Reading the vault's venues…</p>
        ) : vault.data.venues.length === 0 ? (
          <p className="pay-sub">
            The vault has no venues in its policy, so deposits stay idle. That is a safe default, not a yield.
          </p>
        ) : (
          <div className="pay-list">
            {vault.data.venues.map((venue, index) => {
              const apr = vault.data?.aprs[index] ?? null;
              return (
                <div className="pay-row" key={venue} style={{ cursor: "default" }}>
                  <div className="pay-row-main">
                    <div className="pay-row-title">Blend</div>
                    <div className="pay-row-note">
                      {venue.slice(0, 6)}…{venue.slice(-4)}
                    </div>
                  </div>
                  <div className="pay-row-amt">
                    <span className="a">{apr === null ? "—" : percent(apr)}</span>
                    <span className="pay-row-note">supply APR</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        <p className="pay-flow-note" style={{ marginTop: 12 }}>
          The vault moves money between these venues inside a policy it cannot break, and it only rebalances
          through operations the policy allows.
        </p>
      </section>

      <div className="pay-note-card">
        <p>
          <b>Earn is a real position, not a savings account.</b> The rate comes from lending venues and can fall
          to zero; a venue that cannot repay makes withdrawals wait. Nothing here is insured, and the vault is not
          a promise of a fixed return.
        </p>
      </div>

      <VaultSheet
        open={mode !== null}
        onClose={() => setMode(null)}
        mode={mode ?? "deposit"}
        vault={vault.data}
        tokenCode={tokenCode}
      />
    </>
  );
}
