# Source recovery on 14 December 2026

The 08:00 KKTC brief was delivered. One of three GSM sources and eleven of
53 independent home catalogues failed their latest checks. Eight of the eleven
were fixed internet catalogues and three were Superbox or Red Box catalogues.
Shared and retired sources are excluded from these totals.

## Release verification

- Validate the [Telsim tariff inventory](tariff-validation-contract.md). The
  four retired 5G Red Box cards on Diğer Faturalı must not interrupt collection
  or create GSM offers. At inspection the page had 185 physical cards.
- Check [Nethouse](https://nethouse.net/paketler) against its own published
  total and each card's paid term. Check the [Gold Surf](https://gold-surf.com/index.html)
  WDSL and ADSL tables, including free months and published totals. Reject
  conflicting or incomplete prices.
- Compare [Telsim Red Box](https://www.kktctelsim.com/tr/servisler/super-5g/5g-teknolojisi/super-5g-red-box)
  mobile and desktop duplicates and exclude JetBox. Verify the four
  [KKTCELL Superbox](https://www.kktcell.com/superbox-nedir) offers against
  their own price IDs. Verify Lifecell Digital's selected infrastructure,
  populated cards and prices before accepting the dynamic catalogue.
- Nethouse, Gold Surf and Red Box each take one new baseline on the first
  successful read. Existing rows remain intact. Later comparable observations
  generate price changes normally.
- Recheck both PrimeNet pages, Gold Surf and Longnet from the production
  network. A backup URL must be a configured official HTTPS equivalent. TLS,
  domain and content checks still apply. The last production failures for
  Airmax and Cyprus Sky were connection refusal and missing DNS respectively.
  Keep both sources tracked and report failures while they remain unreachable.
- Verify all nine [monitored ad pages](ad-scan-reliability.md) after the next
  scheduled run. The Xrealnet exclusion is specific to ad tracking. Telsim
  returned nine ads with 16 of 20 media items stored at the incident check.
  Do not treat a partial scan or an inaccessible page as proof of absence.
- Compare the daily email with the last completed checks at its cutoff.
  The plain text and HTML should identify missing catalogues and completion
  ratios. No raw provider messages or request URLs belong in the warning.

These checks describe the intended release. Live provider recovery must be
verified after deployment. No operational settings are changed by these notes.
