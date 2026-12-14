# Changelog

## Unreleased

- Integrated #183 with the upstream Sales tab, market sales and preferred-currency totals. The separate financial review store and backup migration are no longer part of this proposal.
- Preserve the original purchase amount and currency in filtered exports even when a rate is unavailable, and flag estimated fees.
- Limit profit to completed sales and exclude zero-cost acquisitions from both sides of ROI.
- Move CSV export beside the filters, add metric definitions and show how many sales contribute to each total.
