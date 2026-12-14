# Source recovery on 14 December 2026

The 08:00 KKTC brief was delivered. One of three GSM sources and eleven of
53 independent home catalogues failed their latest checks. Eight of the eleven
were fixed internet catalogues and three were Superbox or Red Box catalogues.
Shared and retired sources are excluded from these totals.

## Revised internet monitoring scope

The afternoon check had 44 successful independent catalogues out of 53.
The revised schedule includes **44 fixed and 3 FWA catalogues**. Airmax,
Cyprus Sky, Gold Surf, Longnet, PrimeNet residential and PrimeNet business
are archived. Two shared catalogues and the previous Multimax archive are
also excluded from coverage. Keep their historical scans, changes, company
directory and social accounts. Archiving must never create a removal event.

Use [Lifecell packages](https://www.lifecelldigital.com/paketler) once for
fixed broadband. Attribute its offers to both Lifecell and KKTCELL. Ignore
Superbox cards in the fixed view. Use the [Lifecell Superbox page](https://www.lifecelldigital.com/superbox-nedir)
and [5G Evinde details](https://www.lifecelldigital.com/paketler/superbox-5g-evinde)
as two required checks for one Lifecell FWA catalogue. Each check has an entry
in `source_meta_json.pages`. A landing page may certify its link to the exact
detail page without quoting prices. The detail page must yield priced tiers.
An incomplete read or conflicting prices leave the catalogue unverified.
The first successful read of each revised Lifecell catalogue establishes a
baseline without comparing it to the old filtered pages.

## Release verification

- Validate the [Telsim tariff inventory](tariff-validation-contract.md). The
  four retired 5G Red Box cards on Diğer Faturalı must not interrupt collection
  or create GSM offers. At inspection the page had 185 physical cards.
- Check [Nethouse](https://nethouse.net/paketler) against its own published
  total and each card's paid term.
- Compare [Telsim Red Box](https://www.kktctelsim.com/tr/servisler/super-5g/5g-teknolojisi/super-5g-red-box)
  mobile and desktop duplicates and exclude JetBox. Verify the four
  [KKTCELL Superbox](https://www.kktcell.com/superbox-nedir) offers against
  their own price IDs. Compare Lifecell's rendered speed options, commitment
  periods and monthly or prepaid prices with the recorded catalogue. Verify
  that the admin panel counts a single Lifecell FWA source and shows the
  state of the package detail alongside it. The official KKTCELL page remains
  an independent check.
- Verify all nine [monitored ad pages](ad-scan-reliability.md) after the next
  scheduled run. The Xrealnet exclusion is specific to ad tracking. Telsim
  returned nine ads with 16 of 20 media items stored at the incident check.
  Do not treat a partial scan or an inaccessible page as proof of absence.
- Compare the daily email with the last completed checks at its cutoff.
  The plain text and HTML should identify missing catalogues and completion
  ratios. No raw provider messages or request URLs belong in the warning.

These checks describe the intended release. Live provider recovery must be
verified after deployment. No operational settings are changed by these notes.
