# Server time, rows read and round spread

Server ms is the capture pass's median; client ms is the timed runs' median. Back to [RESULTS.md](../RESULTS.md).

## From a write to its event

| case                      | pg 18 server / client ms | 8.4 server / client ms | 9.7 server / client ms | MariaDB 11.8 server / client ms | MariaDB 12.3 server / client ms | pg 18 rows read | 8.4 rows read | 9.7 rows read | MariaDB 11.8 rows read | MariaDB 12.3 rows read | pg 18 round medians | 8.4 round medians | 9.7 round medians | MariaDB 11.8 round medians | MariaDB 12.3 round medians |
| ------------------------- | -----------------------: | ---------------------: | ---------------------: | ------------------------------: | ------------------------------: | --------------: | ------------: | ------------: | ---------------------: | ---------------------: | ------------------: | ----------------: | ----------------: | -------------------------: | -------------------------: |
| `feed:own:changes:bare`   |              0.34 / 3.25 |               – / 8.55 |               – / 8.86 |                        – / 10.2 |                        – / 9.36 |               6 |           NaN |           NaN |                    NaN |                    NaN |   3.07–3.46 (n=100) | 7.94–10.1 (n=100) | 8.20–9.46 (n=100) |          8.45–12.4 (n=100) |          8.40–10.0 (n=100) |
| `feed:quiet:changes:bare` |              0.39 / 3.44 |               – / 9.17 |               – / 7.91 |                        – / 8.84 |                        – / 9.30 |               6 |           NaN |           NaN |                    NaN |                    NaN |   3.06–3.90 (n=100) | 7.42–9.84 (n=100) | 7.52–8.60 (n=100) |          7.81–18.4 (n=100) |          8.58–10.1 (n=100) |
