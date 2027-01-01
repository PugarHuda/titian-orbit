/** The figures take a few seconds to read from the chain: say so instead of showing an empty page. */
export default function Loading() {
  return (
    <div className="page">
      <div className="page-head">
        <p className="kicker" suppressHydrationWarning data-i18n="">Last 7 days, from contract events</p>
        <h1 suppressHydrationWarning data-i18n="">Numbers</h1>
        <p className="lede" role="status" suppressHydrationWarning data-i18n="">Reading the contract now. Usually a few seconds.</p>
      </div>
    </div>
  );
}
