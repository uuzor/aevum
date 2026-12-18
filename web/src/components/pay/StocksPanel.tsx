/**
 * The research answer, in the product, because "why is there no stocks tab"
 * gets asked the moment the tab exists. Everything here was checked against
 * mainnet on 2026-12-16: issuer `home_domain` values, `stellar.toml` contents,
 * and order books, via `horizon.stellar.org`.
 */
export function StocksPanel() {
  return (
    <div className="pay-stocks">
      <p className="pay-sub">
        No tokenized stock is verified on Stellar, so there is nothing here to price or swap.
        What we found instead:
      </p>
      <ul className="pay-points">
        <li>
          Assets tickered TSLA, AAPL, NVDA, MSFT, AMZN, SPY, QQQ, COIN and MSTR all exist on the
          network, and every issuer we checked fails verification:{" "}
          <code>nasdaqstellar.org</code> serves a certificate for another host,{" "}
          <code>blackrock.com.se</code> does not resolve, and <code>xstocks.xai.trading</code> names
          itself as its own organisation in its toml.
        </li>
        <li>
          The books we sampled on those assets hold asks and no bids — an issuer can sell you the
          token, but nothing there can buy it back.
        </li>
        <li>
          Stellar does carry real-world funds, and they are the row that says <em>verified</em> in
          Tokens: Franklin Templeton&apos;s BENJI and Ondo&apos;s USDY, both issued from their own
          domains.
        </li>
        <li>
          Tokenized equities do trade, just not here: xStocks lists Solana, Ethereum, Arbitrum and
          Base; Dinari lists Avalanche. A Stellar wallet cannot reach them without a bridge or a
          regulated broker on the other side.
        </li>
      </ul>
      <p className="pay-sub">
        So a stock tab would need a verified issuer on Stellar first. Until one exists, anything
        with a stock ticker on this network is a claim, not a share.
      </p>
    </div>
  );
}
