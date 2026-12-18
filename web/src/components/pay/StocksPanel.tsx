/**
 * The research answer, in the product, because "why is there no stocks tab"
 * gets asked the moment the tab exists. Checked against mainnet on 2026-12-16:
 * issuer `home_domain` values, `stellar.toml` contents and order books via
 * `horizon.stellar.org`, AMM routes via the Aquarius API, and the Reflector
 * price feeds.
 */
export function StocksPanel() {
  return (
    <div className="pay-stocks">
      <p className="pay-sub">
        One tokenized index fund exists on Stellar, and this app can neither hold it nor price it.
      </p>
      <ul className="pay-points">
        <li>
          JQQQ is real: the Janus Henderson Nasdaq-100 Index Fund, issued through Centrifuge, with
          5,000,001.75 units outstanding. It is a Soroban token with no classic issuer, so there is no
          trustline to open and no order book to trade against, and it ships <code>allow_user</code>,{" "}
          <code>pause</code> and <code>force_transfer</code> — an account must be approved before it
          can receive one. No AMM prices it, and neither does the Reflector oracle.
        </li>
        <li>
          Assets tickered TSLA, AAPL, NVDA, MSFT, AMZN, SPY, QQQ, COIN and MSTR all exist on the
          network, and every issuer we checked fails verification:{" "}
          <code>nasdaqstellar.org</code> serves a certificate for another host,{" "}
          <code>blackrock.com.se</code> does not resolve, and <code>xstocks.xai.trading</code> names
          itself as its own organisation in its toml. The books we sampled on those hold asks and no
          bids.
        </li>
        <li>
          Stellar does carry real-world funds you can hold here, and they are the rows that say{" "}
          <em>verified</em> in Tokens: Franklin Templeton&apos;s BENJI, Ondo&apos;s USDY, and
          Etherfuse&apos;s CETES, USTRY and TESOURO.
        </li>
        <li>
          Tokenized equities do trade, just not here: xStocks lists Solana, Ethereum, Arbitrum and
          Base; Dinari lists Avalanche. A Stellar wallet cannot reach them without a bridge or a
          regulated broker on the other side.
        </li>
      </ul>
      <p className="pay-sub">
        A stock tab needs an issuer that lets an ordinary account hold the token, and a venue that
        quotes it. Until both exist, a stock ticker on this network is a claim, not a share.
      </p>
    </div>
  );
}
