# The servers side by side

Median (p95) client ms of the code under test on each server, and its ratio to the fastest correct answer PostgreSQL gives to the same question. Back to [RESULTS.md](../RESULTS.md).

## Count of the books of each category

| query                                                                       | indexes |       pg 18 |        8.4 |         9.7 | MariaDB 11.8 | MariaDB 12.3 | 8.4 ÷ pg | 9.7 ÷ pg | MariaDB 11.8 ÷ pg | MariaDB 12.3 ÷ pg | pg baseline | index used pg 18 / 8.4 / 9.7 / MariaDB 11.8 / MariaDB 12.3 | flags   |
| --------------------------------------------------------------------------- | ------- | ----------: | ---------: | ----------: | -----------: | -----------: | -------: | -------: | ----------------: | ----------------: | ----------- | ---------------------------------------------------------- | ------- |
| `group("category", count)`                                                  | none    | 15.5 (18.3) | 85.9 (125) |  84.9 (101) |    240 (283) |    249 (300) |    5.53× |    5.47× |               15× |               16× | field       | no / no / no / no / no                                     | > 2× pg |
| `map({ category, title: key("title").key("fr") }).group("category", count)` | none    | 21.5 (31.1) | 89.9 (124) |  89.8 (108) |    258 (390) |    254 (305) |    5.79× |    5.78× |               17× |               16× | field       | no / no / no / no / no                                     | > 2× pg |
| `group("category", rows.filter(key("_id").lt(v)).count())`                  | none    | 16.8 (19.8) | 90.1 (123) | 86.4 (97.1) |    254 (355) |    248 (305) |    5.38× |    5.15× |               15× |               15× | filtered    | no / no / no / no / no                                     | > 2× pg |

## The rows of one small instance, read across instances

| query                                               | indexes |       pg 18 |         8.4 |         9.7 | MariaDB 11.8 | MariaDB 12.3 | 8.4 ÷ pg | 9.7 ÷ pg | MariaDB 11.8 ÷ pg | MariaDB 12.3 ÷ pg | pg baseline | index used pg 18 / 8.4 / 9.7 / MariaDB 11.8 / MariaDB 12.3 | flags |
| --------------------------------------------------- | ------- | ----------: | ----------: | ----------: | -----------: | -----------: | -------: | -------: | ----------------: | ----------------: | ----------- | ---------------------------------------------------------- | ----- |
| `filter(key("_instance").eq(id)), across instances` | none    | 1.17 (1.49) | 1.09 (1.42) | 1.05 (1.46) |  1.50 (2.48) |  1.55 (2.05) |    0.93× |    0.89× |             1.28× |             1.33× | filter      | no / no / no / no / no                                     |       |
| `getAll(["", id], "_instance"), across instances`   | none    | 1.18 (1.67) | 1.25 (1.55) | 1.07 (1.55) |  1.52 (4.18) |  1.44 (1.92) |    1.07× |    0.92× |             1.30× |             1.23× | filter      | no / no / no / no / no                                     |       |

## Writes

| query                                           | indexes |       pg 18 |         8.4 |         9.7 | MariaDB 11.8 | MariaDB 12.3 | 8.4 ÷ pg | 9.7 ÷ pg | MariaDB 11.8 ÷ pg | MariaDB 12.3 ÷ pg | pg baseline | index used pg 18 / 8.4 / 9.7 / MariaDB 11.8 / MariaDB 12.3 | flags   |
| ----------------------------------------------- | ------- | ----------: | ----------: | ----------: | -----------: | -----------: | -------: | -------: | ----------------: | ----------------: | ----------- | ---------------------------------------------------------- | ------- |
| `get(id).update({ rating })`                    | none    | 1.06 (1.29) | 2.39 (3.13) | 2.24 (3.02) |  2.29 (3.66) |  2.19 (2.80) |    2.26× |    2.12× |             2.17× |             2.07× | update      | no / no / no / no / no                                     | > 2× pg |
| `insert([100 rows]), then getAll(ids).delete()` | none    | 5.26 (6.30) | 7.98 (10.5) | 7.01 (8.97) |  7.51 (9.07) |  7.08 (8.99) |    1.52× |    1.33× |             1.43× |             1.34× | insert      | no / no / no / no / no                                     |         |

## From a write to its event

| query                                              | indexes |       pg 18 |         8.4 |         9.7 | MariaDB 11.8 | MariaDB 12.3 | 8.4 ÷ pg | 9.7 ÷ pg | MariaDB 11.8 ÷ pg | MariaDB 12.3 ÷ pg | pg baseline | index used pg 18 / 8.4 / 9.7 / MariaDB 11.8 / MariaDB 12.3 | flags   |
| -------------------------------------------------- | ------- | ----------: | ----------: | ----------: | -----------: | -----------: | -------: | -------: | ----------------: | ----------------: | ----------- | ---------------------------------------------------------- | ------- |
| `changes(): a write, until its event arrives`      | none    | 3.25 (4.02) | 8.55 (11.3) | 8.86 (11.3) |  10.2 (14.2) |  9.36 (11.7) |    2.63× |    2.73× |             3.12× |             2.88× | changes     | no / no / no / no / no                                     | > 2× pg |
| `the same, after 6,000 writes of another instance` | none    | 3.44 (4.38) | 9.17 (11.1) | 7.91 (9.74) |  8.84 (22.2) |  9.30 (11.7) |    2.67× |    2.30× |             2.57× |             2.70× | changes     | no / no / no / no / no                                     | > 2× pg |
