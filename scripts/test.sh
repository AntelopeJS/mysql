#!/usr/bin/env bash
set -uo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root" || exit 1
images=${MYSQL_TEST_IMAGES:-mysql:8.4 mysql:9.7 mariadb:11.8 mariadb:12.3 $(printf 'mcr.microsoft.com/mssql/server:%s-latest ' 2017 2019 2022 2025) postgres:18-alpine sqlite:file sqlite:memory}
memory_kb=$(awk '$1 == "MemTotal:" { print $2 }' /proc/meminfo 2>/dev/null)
two_images_kb=$((12 * 1024 * 1024))
parallel=${MYSQL_TEST_PARALLEL:-$((${memory_kb:-$two_images_kb} < two_images_kb ? 1 : 2))}
servers=${MYSQL_TEST_SERVERS:-4}
record=${MYSQL_TEST_TIMES:-}
prefix=${MYSQL_TEST_CONTAINER_PREFIX:-ajs-sql-test}
password=antelopejs-test
weights="$root/scripts/test-times.tsv"
logs=$(mktemp -d "${TMPDIR:-/tmp}/ajs-sql-test.XXXXXX")
trap 'rm -rf "$logs"' EXIT
ajs="$root/node_modules/.bin/ajs"
shard=${ANTELOPEJS_CI_SHARD:-1/1}
if [[ ! $shard =~ ^([1-9][0-9]*)/([1-9][0-9]*)$ ]] || ((BASH_REMATCH[1] > BASH_REMATCH[2])); then
  echo "ANTELOPEJS_CI_SHARD must be <shard>/<count>, such as 2/4, not $shard" >&2
  exit 2
fi
shard_index=$((BASH_REMATCH[1] - 1)) shard_count=${BASH_REMATCH[2]}
if [[ ! $servers =~ ^[1-9][0-9]*$ ]]; then
  echo "MYSQL_TEST_SERVERS must be a whole number of at least 1, not $servers" >&2
  exit 2
fi
if [[ -n ${MYSQL_TEST_URL:-} ]]; then
  images=$MYSQL_TEST_URL servers=1
fi
read -ra all_images <<<"$images"
image_count=${#all_images[@]}
spare=()
for image in "${all_images[@]}"; do
  case "$image" in
    sqlite:*) ;;
    */server:2025-*) spare=("$image" "${spare[@]}" "$image") ;;
    *) spare+=("$image") ;;
  esac
done
((${#spare[@]})) || spare=("${all_images[@]}")
shard_images=("${all_images[@]}")
for ((i = image_count; i < shard_count; i++)); do
  shard_images+=("${spare[(i - image_count) % ${#spare[@]}]}")
done
images="" slice=0 slices=0
if ((shard_count <= image_count)); then
  slices=1
  for ((i = shard_index; i < image_count; i += shard_count)); do
    images+="${all_images[i]} "
  done
else
  images=${shard_images[shard_index]}
  for i in "${!shard_images[@]}"; do
    [[ ${shard_images[i]} == "$images" ]] || continue
    ((i < shard_index)) && slice=$((slice + 1))
    slices=$((slices + 1))
  done
fi
if [[ ${1:-} == --build ]]; then
  if [[ -z ${MYSQL_TEST_URL:-} ]]; then
    for image in $images; do
      [[ $image == sqlite:* ]] && continue
      docker pull -q "$image" >/dev/null 2>&1 &
    done
  fi
  pnpm run --silent build || exit 1
  wait
fi

family_of() {
  case "$1" in
    postgres*) echo postgres ;;
    sqlite*) echo sqlite ;;
    sqlserver* | */mssql/*) echo sqlserver ;;
    *) echo mysql ;;
  esac
}

plan_family() {
  local family
  family=$(family_of "$1")
  if [[ -f dist/test/helpers/test-files.js ]]; then
    MYSQL_TEST_URL=$1 node dist/test/helpers/test-files.js >"$logs/files.$family" || exit 1
  fi
  if ! grep -qs $'\t'dist/test/ "$logs/files.$family"; then
    echo "no test files under dist/test; run pnpm run build first" >&2
    exit 1
  fi
  {
    cut -f1 "$logs/files.$family" | sort -u
    printf '%s\n' external decorators chains
  } >"$logs/units.$family"
  awk -F'\t' -v servers="$servers" -v family="$family/" '
  FILENAME == ARGV[1] {
    if (index($2, family) == 1) { weight[substr($2, length(family) + 1)] = $1; total += $1; known++ }
    next
  }
  { units[++n] = $1; w[n] = ($1 in weight) ? weight[$1] : total / known }
  END {
    for (i = 1; i <= n; i++) for (j = i + 1; j <= n; j++)
      if (w[j] > w[i] || (w[j] == w[i] && units[j] < units[i])) { t = w[i]; w[i] = w[j]; w[j] = t; t = units[i]; units[i] = units[j]; units[j] = t }
    for (i = 1; i <= n; i++) {
      best = 1
      for (s = 2; s <= servers; s++) if (load[s] < load[best]) best = s
      load[best] += w[i]
      print best "\t" units[i]
    }
  }
' "$weights" "$logs/units.$family" |
    awk -F'\t' -v slice="$slice" -v slices="$slices" '($1 - 1) % slices == slice { print int(($1 - 1) / slices) + 1 "\t" $2 }' >"$logs/plan.$family"
}
for image in $images; do
  servers=$((servers * slices)) plan_family "$image" || exit 1
done

run_unit() {
  local url=$1 unit=$2 args=() file
  case "$unit" in
    external) MYSQL_TEST_URL=$url pnpm run --silent test:external:run ;;
    decorators) MYSQL_TEST_URL=$url scripts/decorators.sh ;;
    chains) MYSQL_TEST_URL=$url node .agents/skills/formal-pipeline-chains/check.mjs --no-build ;;
    *)
      while read -r file; do args+=(-f "$file"); done < <(awk -F'\t' -v units=" $unit " 'index(units, " " $1 " ") { print $2 }' "$logs/files.$(family_of "$url")")
      MYSQL_TEST_URL=$url "$ajs" module test --timeout 30000 . "${args[@]}"
      ;;
  esac
}

run_bin() {
  local url=$1 label=$2 bin=$3 b unit owned=() suites=() batch started family
  family=$(family_of "$url")
  while IFS=$'\t' read -r b unit; do
    [[ $b == "$bin" && $unit@$url != external@sqlite:memory ]] || continue
    case "$unit" in
      external | decorators | chains) suites+=("$unit") ;;
      *) owned+=("$unit") ;;
    esac
  done <"$logs/plan.$family"
  if [[ -n $record ]]; then
    batch=("${owned[@]}" "${suites[@]}")
  else
    batch=("${owned[*]}" "${suites[@]}")
  fi
  for unit in "${batch[@]}"; do
    [[ -n $unit ]] || continue
    local name=${unit%% *} log
    case "$name" in external | decorators | chains) ;; *) name=owned ;; esac
    log="$label.$bin.$name"
    started=$SECONDS
    run_unit "$url" "$unit" >>"$logs/$log.log" 2>&1 || { grep -qx "$log" "$logs/failed" 2>/dev/null || echo "$log" >>"$logs/failed"; }
    [[ -n $record ]] && printf '%s\t%s\n' "$((SECONDS - started))" "$family/$unit" >>"$logs/times"
  done
}

report() {
  local label=$1 name passing counts=""
  [[ -n ${GITHUB_ACTIONS:-} ]] || return 0
  for name in owned external decorators; do
    passing=$(cat "$logs/$label".*."$name.log" 2>/dev/null | grep -aoE '[0-9]+ passing' | awk '{ sum += $1 } END { print sum + 0 }')
    counts+="${counts:+, }$passing $name"
  done
  echo "::notice title=Tests of shard $shard::$label passing: $counts"
}

start_postgres() {
  local image=$1 name=$2 tries=0 port
  docker run -d --rm --name "$name" --tmpfs /var/lib/postgresql -e POSTGRES_PASSWORD="$password" -p 127.0.0.1::5432 "$image" >/dev/null || return 1
  until docker exec "$name" pg_isready -qh127.0.0.1; do
    tries=$((tries + 1))
    [[ $tries -gt 180 ]] && return 1
    sleep 1
  done
  port=$(docker port "$name" 5432/tcp | head -n 1)
  echo "postgres://postgres:$password@127.0.0.1:${port##*:}/postgres"
}

# SQL Server asks for 2 GB, so the groups of tests share one, each on databases of its own.
start_sqlserver() {
  local image=$1 name=$2 tries=0 port sa="Ajs-$password-1"
  docker run -d --rm --name "$name" -e ACCEPT_EULA=Y -e MSSQL_PID=Developer -e MSSQL_SA_PASSWORD="$sa" -p 127.0.0.1::1433 "$image" >/dev/null || return 1
  until docker logs "$name" 2>&1 | grep -q 'Recovery is complete'; do
    tries=$((tries + 1))
    [[ $tries -gt 180 ]] && return 1
    sleep 1
  done
  port=$(docker port "$name" 1433/tcp | head -n 1)
  echo "sqlserver://sa:$sa@127.0.0.1:${port##*:}/master?trustServerCertificate=true"
}

start_server() {
  local image=$1 name=$2 tries=0 port client=mysql args=(--performance-schema=OFF --innodb-redo-log-capacity=32M)
  case "$(family_of "$image")" in
    postgres)
      start_postgres "$image" "$name"
      return
      ;;
    sqlite)
      echo "$image"
      return
      ;;
    sqlserver)
      start_sqlserver "$image" "$name"
      return
      ;;
  esac
  [[ $image == *mariadb* ]] && client=mariadb args=(--log-bin=mariadb-bin --server-id=1)
  docker run -d --rm --name "$name" --tmpfs /var/lib/mysql -e MYSQL_ROOT_PASSWORD="$password" -p 127.0.0.1::3306 "$image" "${args[@]}" >/dev/null || return 1
  until docker exec "$name" "$client" -uroot -p"$password" -h127.0.0.1 -e 'SELECT 1' >/dev/null 2>&1; do
    tries=$((tries + 1))
    [[ $tries -gt 180 ]] && return 1
    sleep 1
  done
  port=$(docker port "$name" 3306/tcp | head -n 1)
  echo "mysql://root:$password@127.0.0.1:${port##*:}/mysql?allowPublicKeyRetrieval=true"
}

run_server() {
  local image=$1 label=$2 bin=$3 url
  local name="$prefix-$label-$bin-$$"
  echo "$name" >>"$logs/containers"
  if ! url=$(start_server "$image" "$name" 2>"$logs/$label.$bin.server.log"); then
    echo "$label.$bin.server" >>"$logs/failed"
    return
  fi
  SQL_TEST_OWNS_SERVER=1 run_bin "$url" "$label" "$bin"
  docker rm -f "$name" >/dev/null 2>&1
}

run_shared() {
  local image=$1 label=$2 name="$prefix-$2-$$" url bin
  echo "$name" >>"$logs/containers"
  if ! url=$(start_server "$image" "$name" 2>"$logs/$label.server.log"); then
    echo "$label.server" >>"$logs/failed"
    return
  fi
  for ((bin = 1; bin <= servers; bin++)); do
    run_bin "$url" "$label" "$bin" &
  done
  wait
  docker rm -f "$name" >/dev/null 2>&1
}

run_image() {
  local image=$1 label=${1//[^a-zA-Z0-9]/-} bin
  if [[ $(family_of "$image") == sqlserver ]]; then
    run_shared "$image" "$label"
  else
    for ((bin = 1; bin <= servers; bin++)); do
      run_server "$image" "$label" "$bin" &
    done
    wait
  fi
  report "$label"
}

finish() {
  trap '' INT TERM HUP
  for job in $(jobs -p); do
    kill -TERM -- "-$job" 2>/dev/null
  done
  wait
  if [[ -f "$logs/containers" ]]; then
    xargs docker rm -f <"$logs/containers" >/dev/null 2>&1
  fi
  local status=$1 failed
  if [[ -f "$logs/failed" ]]; then
    status=1
    while read -r failed; do
      echo "=== $failed ==="
      cat "$logs/$failed.log"
    done <"$logs/failed"
  fi
  if [[ -n $record && -f "$logs/times" ]]; then
    touch "$record"
    awk -F'\t' '
  FILENAME == ARGV[1] { if (!($2 in top) || $1 > top[$2]) top[$2] = $1; ran[$2]; next }
  !($2 in ran) { top[$2] = $1 }
  END { for (unit in top) print top[unit] "\t" unit }
' "$logs/times" "$record" | sort -k1,1nr -k2 >"$logs/record"
    cat "$logs/record" >"$record"
  fi
  exit "$status"
}
trap 'finish 130' INT
trap 'finish 143' TERM
trap 'finish 129' HUP

run_specs() {
  "$root/node_modules/.bin/mocha" "dist/test/unit/**/*.spec.js" --timeout 30000 >"$logs/unit.log" 2>&1 || echo unit >>"$logs/failed"
}

if [[ -n "${MYSQL_TEST_URL:-}" ]]; then
  ((shard_index == 0)) && run_specs
  run_bin "$MYSQL_TEST_URL" url 1
  report url
  finish 0
fi
set -m
((shard_index == 0)) && run_specs &
for image in $images; do
  while [[ $(jobs -rp | wc -l) -ge $parallel ]]; do
    wait -n
  done
  run_image "$image" &
done
set +m
wait
finish 0
