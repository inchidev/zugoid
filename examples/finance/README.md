# Finance

Add these files at the root of an Artifacts repository, then connect that Project to a draft App with a Factory `app` target. `factory.sh` runs the forecast and browser tests and produces `factory-build.json`. In the draft, attach Views of the following databases and expose the listed fields.

| Database | Fields |
| --- | --- |
| Finance · Accounts | `Balance`, `Currency`, `Balance date`, `Reserve` |
| Finance · Income | `Expected date`, `Amount`, `Currency`, `Received` |
| Finance · Debts | `Due date`, `Outstanding`, `Receivable`, `Currency`, `Monthly payment`, `Payments remaining`, optional `Final payment` |
| Finance · Recurring | `Next date`, `Amount`, `Currency`, `Frequency`, `Active` |
| Finance · Purchases | `Target date`, `Budget`, `Currency`, `Purchased` |
| Finance · Transactions | `Date`, `Amount`, `Currency`, `Account` |

Enter the currency as a three-letter code and transaction amounts as signed numbers. `Account` is the exact title of the account. With a dated balance, Finance adds matching transactions after that date. A debt's `Due date` is the next unpaid payment. Update that date and the remaining count after recording a payment. `Frequency` accepts `weekly`, `monthly`, or `yearly`. Finance estimates one currency at a time. It keeps a what-if purchase in the form and reads existing financial records from Data.
