# The servers side by side

Median (p95) client ms of the code under test on each server, and its ratio to the fastest correct answer PostgreSQL gives to the same question. Back to [RESULTS.md](../RESULTS.md).

## Rows by id or by an indexed title

| query                            | indexes  |       pg 18 |         8.4 |         9.7 | MariaDB 11.8 | MariaDB 12.3 |      SQLite | 8.4 ÷ pg | 9.7 ÷ pg | MariaDB 11.8 ÷ pg | MariaDB 12.3 ÷ pg | SQLite ÷ pg | pg baseline | index used pg 18 / 8.4 / 9.7 / MariaDB 11.8 / MariaDB 12.3 / SQLite | flags |
| -------------------------------- | -------- | ----------: | ----------: | ----------: | -----------: | -----------: | ----------: | -------: | -------: | ----------------: | ----------------: | ----------: | ----------- | ------------------------------------------------------------------- | ----- |
| `get(id)`                        | none     | 0.70 (1.10) | 0.46 (0.75) | 0.44 (0.69) |  0.73 (1.25) |  0.78 (1.16) | 0.04 (0.11) |    0.65× |    0.63× |             1.05× |             1.12× |       0.06× | get         | no / no / no / no / no / no                                         |       |
| `getAll([20 titles], "titleFr")` | declared | 1.15 (1.53) | 1.22 (1.74) | 1.15 (1.44) |  1.48 (1.87) |  1.58 (3.58) | 0.23 (0.41) |    1.06× |    1.00× |             1.29× |             1.37× |       0.20× | getAll      | yes / yes / yes / yes / yes / yes                                   |       |

## Count of the books of each category

| query                                                                       | indexes |       pg 18 |        8.4 |         9.7 | MariaDB 11.8 | MariaDB 12.3 |      SQLite | 8.4 ÷ pg | 9.7 ÷ pg | MariaDB 11.8 ÷ pg | MariaDB 12.3 ÷ pg | SQLite ÷ pg | pg baseline | index used pg 18 / 8.4 / 9.7 / MariaDB 11.8 / MariaDB 12.3 / SQLite | flags                                          |
| --------------------------------------------------------------------------- | ------- | ----------: | ---------: | ----------: | -----------: | -----------: | ----------: | -------: | -------: | ----------------: | ----------------: | ----------: | ----------- | ------------------------------------------------------------------- | ---------------------------------------------- |
| `group("category", count)`                                                  | none    | 16.6 (19.9) | 90.7 (127) | 87.1 (96.0) |    251 (285) |    246 (286) | 33.8 (42.3) |    5.46× |    5.24× |               15× |               15× |       2.03× | field       | no / no / no / no / no / no                                         | > 2× pg                                        |
| `map({ category, title: key("title").key("fr") }).group("category", count)` | none    | 23.6 (41.3) | 94.3 (127) |  87.9 (106) |    256 (288) |    261 (307) | 48.8 (58.3) |    5.67× |    5.29× |               15× |               16× |       2.94× | field       | no / no / no / no / no / no                                         | > 2× pg                                        |
| `group("category", rows.filter(key("_id").lt(v)).count())`                  | none    | 19.0 (24.5) | 91.9 (123) |  87.8 (130) |    253 (292) |    260 (317) | 37.9 (43.1) |    4.82× |    4.61× |               13× |               14× |       1.99× | filtered    | no / no / no / no / no / no                                         | > 2× pg (8.4, 9.7, MariaDB 11.8, MariaDB 12.3) |

## The rows of one small instance, read across instances

| query                                               | indexes |       pg 18 |         8.4 |         9.7 | MariaDB 11.8 | MariaDB 12.3 |      SQLite | 8.4 ÷ pg | 9.7 ÷ pg | MariaDB 11.8 ÷ pg | MariaDB 12.3 ÷ pg | SQLite ÷ pg | pg baseline | index used pg 18 / 8.4 / 9.7 / MariaDB 11.8 / MariaDB 12.3 / SQLite | flags |
| --------------------------------------------------- | ------- | ----------: | ----------: | ----------: | -----------: | -----------: | ----------: | -------: | -------: | ----------------: | ----------------: | ----------: | ----------- | ------------------------------------------------------------------- | ----- |
| `filter(key("_instance").eq(id)), across instances` | none    | 1.25 (1.59) | 1.21 (1.61) | 1.10 (1.37) |  1.38 (1.83) |  1.41 (1.93) | 0.47 (0.57) |    0.97× |    0.88× |             1.11× |             1.14× |       0.38× | getAll      | no / no / no / no / no / no                                         |       |
| `getAll(["", id], "_instance"), across instances`   | none    | 1.24 (1.51) | 1.23 (1.64) | 1.13 (1.43) |  1.42 (1.82) |  1.35 (1.97) | 0.52 (0.63) |    0.99× |    0.91× |             1.14× |             1.08× |       0.42× | getAll      | no / no / no / no / no / no                                         |       |

## Writes

| query                                           | indexes |       pg 18 |         8.4 |         9.7 | MariaDB 11.8 | MariaDB 12.3 |      SQLite | 8.4 ÷ pg | 9.7 ÷ pg | MariaDB 11.8 ÷ pg | MariaDB 12.3 ÷ pg | SQLite ÷ pg | pg baseline | index used pg 18 / 8.4 / 9.7 / MariaDB 11.8 / MariaDB 12.3 / SQLite | flags         |
| ----------------------------------------------- | ------- | ----------: | ----------: | ----------: | -----------: | -----------: | ----------: | -------: | -------: | ----------------: | ----------------: | ----------: | ----------- | ------------------------------------------------------------------- | ------------- |
| `get(id).update({ rating })`                    | none    | 1.11 (1.36) | 2.41 (3.51) | 2.16 (2.85) |  2.13 (2.66) |  2.09 (3.58) | 0.12 (0.25) |    2.18× |    1.95× |             1.92× |             1.88× |       0.11× | update      | no / no / no / no / no / no                                         | > 2× pg (8.4) |
| `insert([100 rows]), then getAll(ids).delete()` | none    | 5.72 (7.79) | 7.96 (10.4) | 7.34 (9.22) |  6.91 (8.49) |  7.02 (10.5) | 1.11 (1.48) |    1.39× |    1.28× |             1.21× |             1.23× |       0.19× | insert      | no / no / no / no / no / no                                         |               |

## From a write to its event

| query                                              | indexes |       pg 18 |         8.4 |         9.7 | MariaDB 11.8 | MariaDB 12.3 |      SQLite | 8.4 ÷ pg | 9.7 ÷ pg | MariaDB 11.8 ÷ pg | MariaDB 12.3 ÷ pg | SQLite ÷ pg | pg baseline | index used pg 18 / 8.4 / 9.7 / MariaDB 11.8 / MariaDB 12.3 / SQLite | flags                                          |
| -------------------------------------------------- | ------- | ----------: | ----------: | ----------: | -----------: | -----------: | ----------: | -------: | -------: | ----------------: | ----------------: | ----------: | ----------- | ------------------------------------------------------------------- | ---------------------------------------------- |
| `changes(): a write, until its event arrives`      | none    | 3.07 (4.62) | 8.76 (11.4) | 8.18 (9.82) |  8.74 (11.8) |  9.68 (12.3) | 0.66 (0.99) |    2.86× |    2.67× |             2.85× |             3.16× |       0.21× | changes     | no / no / no / no / no / no                                         | > 2× pg (8.4, 9.7, MariaDB 11.8, MariaDB 12.3) |
| `the same, after 6,000 writes of another instance` | none    | 2.91 (3.45) | 8.64 (11.3) | 7.90 (10.6) |  8.66 (10.7) |  8.87 (16.4) | 0.59 (0.95) |    2.96× |    2.71× |             2.97× |             3.04× |       0.20× | changes     | no / no / no / no / no / no                                         | > 2× pg (8.4, 9.7, MariaDB 11.8, MariaDB 12.3) |
