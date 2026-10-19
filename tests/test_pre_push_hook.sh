#!/usr/bin/env bash
# Tests del portero de publicación (.githooks/pre-push).
# Ejecutar: bash tests/test_pre_push_hook.sh
# Cada caso construye un repo temporal con historia específica y corre el hook
# simulando un push a github.com. Debe bloquear (rc=1) lo peligroso y pasar (rc=0) lo legítimo.

set -u

HOOK="${HOOK:-$(cd "$(dirname "$0")/.." && pwd)/.githooks/pre-push}"
SANDBOX="$(mktemp -d /tmp/hooktest.XXXXXX)"
REMOTE="$SANDBOX/fake.github.com/repo.git"
ZERO="0000000000000000000000000000000000000000"
FAILED=0
PASSED=0

mkdir -p "$(dirname "$REMOTE")" && git init -q --bare "$REMOTE"

cleanup() { rm -rf "$SANDBOX"; }
trap cleanup EXIT

# ---- helpers ----

new_repo() {
	cd "$SANDBOX"
	rm -rf work
	git init -q -b main work
	cd work
	git config user.email t@t.local
	git config user.name test
	git config core.hooksPath "$SANDBOX/hookdir"
	mkdir -p "$SANDBOX/hookdir"
	cp "$HOOK" "$SANDBOX/hookdir/pre-push"
	chmod +x "$SANDBOX/hookdir/pre-push"
	git remote add gitsim "$REMOTE"
}

commit() {
	git add -A 2>/dev/null
	git commit -qm "$1"
}

# corre el hook como lo haría git push: remote ya tiene REMOTE_SHA (o 0000 para rama nueva)
run_hook() {
	local remote_sha="${1:-$ZERO}"
	echo "refs/heads/main $(git rev-parse HEAD) refs/heads/main $remote_sha" \
		| "$SANDBOX/hookdir/pre-push" gitsim "$REMOTE" 2>&1
}

expect_block() {
	local name="$1" rc="$2" out="$3"
	if [ "$rc" -ne 0 ]; then
		echo "PASS  $name (rc=$rc, bloqueado)"
		PASSED=$((PASSED + 1))
	else
		echo "FAIL  $name — esperaba BLOQUEO (rc!=0), rc=0"
		echo "$out" | sed 's/^/      /'
		FAILED=$((FAILED + 1))
	fi
}

expect_pass() {
	local name="$1" rc="$2" out="$3"
	if [ "$rc" -eq 0 ]; then
		echo "PASS  $name (rc=0, pasó)"
		PASSED=$((PASSED + 1))
	else
		echo "FAIL  $name — esperaba PASO (rc=0), rc=$rc"
		echo "$out" | sed 's/^/      /'
		FAILED=$((FAILED + 1))
	fi
}

echo "== Portero de publicación: suite de regresión =="

# ---- Casos positivos: DEBE bloquear ----

# B1: planning en commit intermedio, tip limpio
new_repo
echo base > base.txt && commit base
mkdir -p .planning && echo conf > .planning/w.md && commit leak-planning
git rm -rq .planning && commit clean-tip
out=$(run_hook "$ZERO"); expect_block "B1 planning en commit intermedio" "$?" "$out"

# B2: secreto añadido y borrado dentro del rango (remoto vacío)
new_repo
mkdir -p src
echo "const apiKey = 'sk-1234567890abcdef12345678';" > src/leak.js && commit add-secret
git rm -q src/leak.js && commit remove-secret
out=$(run_hook "$ZERO"); expect_block "B2 secreto añadido+borrado en rango" "$?" "$out"

# B3: password en config con ruta con espacio, solo en contenido sin cambios (chequeo 3)
new_repo
mkdir -p "my config"
printf "API_URL=https://x\nDB_PASSWORD=SuperReal12345\n" > "my config/real.env" && commit config-v1
printf "API_URL=https://y\nDB_PASSWORD=SuperReal12345\n" > "my config/real.env" && commit config-v2
prev=$(git rev-parse HEAD~1)
out=$(run_hook "$prev"); expect_block "B3 config con espacio y password sin diff" "$?" "$out"

# ---- Casos negativos: DEBE pasar ----

# B4: código legítimo que referencia env vars (falso positivo histórico)
# Con commit base para que el diff no esté vacío (el caso root..HEAD vacío es B6)
new_repo
mkdir -p src
echo "export const NAME = 'giskard';" > src/index.js && commit base
echo "const apiKey = process.env.GISKARD_API_KEY;" > src/provider.js && commit legit-env
out=$(run_hook "$ZERO"); expect_pass "B4 referencia env legitima" "$?" "$out"

# B5: fixture con password dummy en tests/ (excluido del escaneo)
# Con commit base para que el diff no esté vacío (el caso root..HEAD vacío es B6)
new_repo
mkdir -p tests
echo 'export {};' > tests/index.js && commit base
echo '{"fixture_password": "test_dummy_secret_value"}' > tests/fixture.json && commit fixture
out=$(run_hook "$ZERO"); expect_pass "B5 fixture en tests/" "$?" "$out"

# B6: repo con UN solo commit con secreto — el caso root..HEAD es un diff vacío
# (agujero: ningún chequeo corre en el primer push de un repo)
new_repo
mkdir -p config
echo 'API_TOKEN="RealSecretValue99"' > config/real.env && commit config-real
out=$(run_hook "$ZERO"); expect_block "B6 secreto en primer commit del repo" "$?" "$out"

# B9: código legítimo — apiKey asignado desde una variable (método), no literal
new_repo
mkdir -p src
echo 'export const x = 1;' > src/base.js && commit base
echo 'const result = { apiKey: key.trim(), url: conn.url };' > src/conn.js && commit legit-var-assign
out=$(run_hook "$ZERO"); expect_pass "B9 asignacion desde variable legitima" "$?" "$out"

# B7: bypass de forgejo (no escanea)
new_repo
mkdir -p .planning
echo conf > .planning/w.md && commit planning-leak
out=$(printf 'refs/heads/main %s refs/heads/main %s' "$(git rev-parse HEAD)" "$ZERO" \
	| "$SANDBOX/hookdir/pre-push" origin "lukegit-git:esfingex/repo.git" 2>&1)
expect_pass "B7 bypass para forgejo" "$?" "$out"

echo "== Resumen: $PASSED pasaron, $FAILED fallaron =="
[ "$FAILED" -eq 0 ]
