#!/bin/bash
export PATH=/usr/bin:/bin:/usr/sbin:/sbin

CB_NPM_REGISTRY_DEFAULT="https://mirrors.cloud.tencent.com/npm/"
CB_NPM_REGISTRY_ALLOWED=(
    "https://mirrors.cloud.tencent.com/npm/"
    "https://registry.npmmirror.com/"
    "https://repo.huaweicloud.com/repository/npm/"
    "https://registry.npmjs.org/"
)

cb_package_gid() {
    local name="${TRIM_GROUPNAME:-codebuddy}" gid
    gid="$(getent group "$name" 2>/dev/null | cut -d: -f3 | head -n 1)" || true
    case "$gid" in ''|*[!0-9]*) return 1 ;; esac
    [ "$gid" != 0 ] || return 1
    printf '%s\n' "$gid"
}
CB_PKG_GID="$(cb_package_gid 2>/dev/null || true)"

cb_trusted_entry() {
    local p="$1" uid gid mode cur
    [ -e "$p" ] || [ -L "$p" ] || return 1
    read -r uid gid mode < <(stat -c '%u %g %a' -- "$p") || return 1
    cur="$(id -u)" || return 1
    [ "$uid" = 0 ] || [ "$uid" = "$cur" ] || return 1
    (( (8#$mode & 0002) == 0 )) || return 1
    if (( (8#$mode & 0020) != 0 )); then
        [ "$gid" = 0 ] || { [ -n "${CB_PKG_GID:-}" ] && [ "$gid" = "$CB_PKG_GID" ]; } || return 1
    fi
    return 0
}

cb_resolve_paths() {
    APP_NAME="${TRIM_APPNAME:-codebuddy}"
    APP_DIR="${TRIM_APPDEST:-/var/apps/${APP_NAME}/target}"
    APP_ROOT_DIR="$(readlink -f -- "${APP_DIR}" 2>/dev/null)" || return 1
    [ -n "${APP_ROOT_DIR}" ] || return 1
    REAL_APP_DIR="${APP_ROOT_DIR}"
    DATA_DIR="${TRIM_PKGVAR:-/var/apps/${APP_NAME}/var}"
    NODE_RUNTIME_APP_DIR="/var/apps/nodejs_v24/target"
    NODE_RUNTIME_BIN="${NODE_RUNTIME_APP_DIR}/bin/node"
    NODE_BIN="$(readlink -f -- "$NODE_RUNTIME_BIN" 2>/dev/null || true)"
    [ -n "$NODE_BIN" ] || NODE_BIN="$NODE_RUNTIME_BIN"
    CB_BIN="${REAL_APP_DIR}/codebuddy/node_modules/@tencent-ai/codebuddy-code/bin/codebuddy"
    SUPERVISOR_JS="${REAL_APP_DIR}/gateway/supervisor.js"
    CB_PROXY_BOOTSTRAP="${REAL_APP_DIR}/gateway/proxy-bootstrap.js"
    CTL_JS="${REAL_APP_DIR}/gateway/ctl.js"
    SOCK="${APP_ROOT_DIR}/app.sock"
    CONTROL_SOCK="${DATA_DIR}/control.sock"
    PID_FILE="${DATA_DIR}/runtime/supervisor.pid"
    LOG="${DATA_DIR}/runtime/supervisor.log"
    NODE_SHIM_DIR="${DATA_DIR}/node-shims"
    WIZARD_ENV="${DATA_DIR}/wizard.env"
    export APP_NAME APP_DIR REAL_APP_DIR DATA_DIR NODE_RUNTIME_APP_DIR NODE_RUNTIME_BIN NODE_BIN CB_BIN SUPERVISOR_JS CB_PROXY_BOOTSTRAP CTL_JS SOCK CONTROL_SOCK PID_FILE LOG NODE_SHIM_DIR WIZARD_ENV
}

cb_secure_alias_chain() {
    local p="$1" depth="${2:-0}" mode target
    [ "$depth" -lt 40 ] || return 1
    case "$p" in /*) ;; *) return 1 ;; esac
    case "$p/" in */../*|*/./*) return 1 ;; esac
    while :; do
        [ -e "$p" ] || [ -L "$p" ] || return 1
        if [ -L "$p" ]; then
            local owner; owner="$(stat -c %u -- "$p")" || return 1
            [ "$owner" = 0 ] || [ "$owner" = "$(id -u)" ] || return 1
            target="$(readlink -- "$p")" || return 1
            case "$target" in /*) ;; *) target="$(dirname -- "$p")/$target" ;; esac
            target="$(realpath -ms -- "$target")" || return 1
            cb_secure_alias_chain "$target" "$((depth + 1))" || return 1
        else
            [ -d "$p" ] || return 1
            cb_trusted_entry "$p" || return 1
        fi
        [ "$p" != / ] || break
        p="$(dirname -- "$p")"
    done
}

cb_secure_chain() {
    local p="$1"
    while :; do
        [ ! -L "$p" ] && [ -d "$p" ] || return 1
        cb_trusted_entry "$p" || return 1
        [ "$p" != / ] || break
        p="$(dirname -- "$p")"
    done
}

cb_secure_file() {
    local p="$1"
    [ ! -L "$p" ] && [ -f "$p" ] || return 1
    [ "$(stat -c %h -- "$p")" = 1 ] || return 1
    cb_trusted_entry "$p" || return 1
    cb_secure_chain "$(dirname -- "$p")"
}

cb_prepare_code() {
    [ "$REAL_APP_DIR" != / ] && [ ! -L "$REAL_APP_DIR" ] && [ -d "$REAL_APP_DIR" ] || return 1
    cb_secure_chain "$(dirname -- "$REAL_APP_DIR")" || return 1
    cb_secure_alias_chain "$APP_DIR" && cb_secure_chain "$APP_ROOT_DIR" || return 1
    [ -z "$(find "$REAL_APP_DIR" -type l -print -quit)" ] || return 1
    [ -z "$(find "$REAL_APP_DIR" -type f -links +1 -print -quit)" ] || return 1
    local uid gid_expr=(-gid 0)
    uid="$(id -u)" || return 1
    [ -z "${CB_PKG_GID:-}" ] || gid_expr+=(-o -gid "$CB_PKG_GID")
    [ -z "$(find "$REAL_APP_DIR" \( -type d -o -type f \) \( \
        -perm /002 -o \
        \( -perm /020 ! \( "${gid_expr[@]}" \) \) -o \
        ! \( -uid 0 -o -uid "$uid" \) \
    \) -print -quit)" ] || return 1
    cb_secure_chain "$REAL_APP_DIR" || return 1
    local f
    for f in "$SUPERVISOR_JS" "$CB_PROXY_BOOTSTRAP" "$CTL_JS" "$CB_BIN" "${REAL_APP_DIR}/gateway/proxy.js" "${REAL_APP_DIR}/gateway/user-launch.js"; do
        cb_secure_file "$f" || return 1
    done
    cb_secure_alias_chain "$NODE_RUNTIME_APP_DIR" || return 1
    [ ! -L "$NODE_RUNTIME_BIN" ] || return 1
    cb_secure_file "$NODE_BIN" || return 1
    [ -x "$NODE_BIN" ]
}

cb_secure_data_alias() {
    local p="$1" depth="${2:-0}" target
    [ "$depth" -lt 40 ] || return 1
    cb_secure_alias_chain "$(dirname -- "$p")" || return 1
    if [ -L "$p" ]; then
        [ "$(stat -c %u -- "$p")" = 0 ] || return 1
        target="$(readlink -- "$p")" || return 1
        case "$target" in /*) ;; *) target="$(dirname -- "$p")/$target" ;; esac
        target="$(realpath -ms -- "$target")" || return 1
        cb_secure_data_alias "$target" "$((depth + 1))" || return 1
    fi
}

cb_prepare_data() {
    local resolved d uid
    uid="$(id -u)" || return 1
    cb_secure_data_alias "$DATA_DIR" || return 1
    resolved="$(readlink -f -- "$DATA_DIR")" || return 1
    [ -n "$resolved" ] && [ "$resolved" != / ] || return 1
    cb_secure_chain "$(dirname -- "$resolved")" || return 1
    DATA_DIR="$resolved"
    CONTROL_SOCK="${DATA_DIR}/control.sock"
    PID_FILE="${DATA_DIR}/runtime/supervisor.pid"
    LOG="${DATA_DIR}/runtime/supervisor.log"
    NODE_SHIM_DIR="${DATA_DIR}/node-shims"
    WIZARD_ENV="${DATA_DIR}/wizard.env"
    mkdir -p -- "$DATA_DIR" || return 1
    [ ! -L "$DATA_DIR" ] && [ -d "$DATA_DIR" ] && [ "$(stat -c %u -- "$DATA_DIR")" = "$uid" ] || return 1
    chmod 0711 -- "$DATA_DIR" || return 1
    for d in "$DATA_DIR/users" "$DATA_DIR/runtime"; do
        [ ! -L "$d" ] || return 1
        if [ -e "$d" ]; then
            [ -d "$d" ] && [ "$(stat -c %u -- "$d")" = "$uid" ] || return 1
            cb_secure_chain "$d" || return 1
        fi
        mkdir -p -- "$d" || return 1
        [ -d "$d" ] && [ "$(stat -c %u -- "$d")" = "$uid" ] || return 1
    done
    chmod 0711 -- "$DATA_DIR/users" && chmod 0700 -- "$DATA_DIR/runtime" || return 1
    if [ -e "$LOG" ] || [ -L "$LOG" ]; then
        cb_secure_file "$LOG" && [ "$(stat -c %u -- "$LOG")" = "$uid" ] || return 1
    fi
    if [ -e "$PID_FILE" ] || [ -L "$PID_FILE" ]; then
        cb_secure_file "$PID_FILE" && [ "$(stat -c %u -- "$PID_FILE")" = "$uid" ] || return 1
    fi
    export DATA_DIR CONTROL_SOCK PID_FILE LOG NODE_SHIM_DIR WIZARD_ENV
}

# 比较形如 <major>.<minor>.<patch>[-<revision>] 的包版本（忽略可选的 v 前缀）。
# 缺省段按 0 处理，因此 2.192.0 == 2.192.0-0；格式非法时返回 1。
cb_ver_le() {
    local a="${1#v}" b="${2#v}"
    local -a ap bp
    local i x y
    IFS='.-' read -r -a ap <<< "$a"
    IFS='.-' read -r -a bp <<< "$b"
    for i in 0 1 2 3; do
        x="${ap[i]:-0}"; y="${bp[i]:-0}"
        case "$x" in ''|*[!0-9]*) return 1 ;; esac
        case "$y" in ''|*[!0-9]*) return 1 ;; esac
        if (( 10#$x < 10#$y )); then return 0; fi
        if (( 10#$x > 10#$y )); then return 1; fi
    done
    return 0
}

cb_log() {
    cb_secure_chain "$(dirname -- "$LOG")" || return 1
    if [ -e "$LOG" ] || [ -L "$LOG" ]; then
        cb_secure_file "$LOG" && [ "$(stat -c %u -- "$LOG")" = "$(id -u)" ] || return 1
    fi
    (umask 077; printf '[%s] %s\n' "$(date '+%F %T')" "$*" >> "$LOG")
}

cb_ensure_node_shims() {
    [ ! -L "$NODE_SHIM_DIR" ] || return 1
    if [ -e "$NODE_SHIM_DIR" ]; then
        [ -d "$NODE_SHIM_DIR" ] && [ "$(stat -c %u -- "$NODE_SHIM_DIR")" = "$(id -u)" ] || return 1
        cb_secure_chain "$NODE_SHIM_DIR" || return 1
    fi
    mkdir -p -- "$NODE_SHIM_DIR" && [ "$(stat -c %u -- "$NODE_SHIM_DIR")" = "$(id -u)" ] || return 1
    chmod 0755 -- "$NODE_SHIM_DIR" || return 1
    local tool file candidate resolved
    for tool in node npm npx; do
        candidate="$NODE_BIN"
        if [ "$tool" != node ]; then
            candidate=""
            for file in "/var/apps/nodejs_v24/target/bin/$tool" "/usr/bin/$tool" "/usr/local/bin/$tool"; do
                [ -x "$file" ] || continue
                resolved="$(readlink -f -- "$file")" || continue
                cb_secure_file "$resolved" || continue
                candidate="$resolved"; break
            done
            [ -n "$candidate" ] || continue
        fi
        file="$NODE_SHIM_DIR/$tool"
        if [ -e "$file" ] || [ -L "$file" ]; then cb_secure_file "$file" || return 1; fi
        rm -f -- "$file" || return 1
        (umask 022; printf '#!/bin/bash\nexec %q "$@"\n' "$candidate" > "$file") || return 1
        chmod 0555 -- "$file" || return 1
    done
}

cb_load_settings() {
    local perm="${wizard_permission_mode:-}" days="${wizard_retention_days:-}" registry="${wizard_npm_registry:-}"
    if [ -e "$WIZARD_ENV" ] || [ -L "$WIZARD_ENV" ]; then
        [ ! -L "$WIZARD_ENV" ] && [ -f "$WIZARD_ENV" ] && [ "$(stat -c %h -- "$WIZARD_ENV")" = 1 ] || return 1
        [ "$(stat -c %u -- "$WIZARD_ENV")" = "$(id -u)" ] || return 1
        [ -n "$perm" ] || perm="$(sed -n 's/^permission_mode=//p' "$WIZARD_ENV" | head -n1)"
        [ -n "$days" ] || days="$(sed -n 's/^retention_days=//p' "$WIZARD_ENV" | head -n1)"
        [ -n "$registry" ] || registry="$(sed -n 's/^npm_registry=//p' "$WIZARD_ENV" | head -n1)"
    fi
    case "$perm" in auto|acceptEdits|default|bypassPermissions) ;; *) perm=acceptEdits ;; esac
    case "$days" in ''|*[!0-9]*) days=90 ;; esac
    [ "${#days}" -le 4 ] || days=90
    local allowed="" item
    for item in "${CB_NPM_REGISTRY_ALLOWED[@]}"; do
        [ "$registry" != "$item" ] || allowed=1
    done
    [ -n "$allowed" ] || registry="$CB_NPM_REGISTRY_DEFAULT"
    CB_PERM="$perm" CB_RETENTION_DAYS="$days" CB_NPM_REGISTRY="$registry"
    local tmp
    tmp="$(mktemp "${DATA_DIR}/.wizard.XXXXXX")" || return 1
    printf 'permission_mode=%s\nretention_days=%s\nnpm_registry=%s\n' "$perm" "$days" "$registry" > "$tmp" || return 1
    chmod 0600 -- "$tmp" && mv -f -- "$tmp" "$WIZARD_ENV" || return 1
    export CB_PERM CB_RETENTION_DAYS CB_NPM_REGISTRY
}

cb_running() {
    cb_secure_file "$PID_FILE" || return 1
    local pid exe uid
    pid="$(cat -- "$PID_FILE")"
    case "$pid" in ''|*[!0-9]*) return 1 ;; esac
    [ "$pid" -gt 1 ] && kill -0 "$pid" 2>/dev/null || return 1
    uid="$(stat -c %u -- "/proc/$pid")" || return 1
    [ "$uid" = "$(id -u)" ] || return 1
    exe="$(readlink -f -- "/proc/$pid/exe")" || return 1
    [ "$exe" = "$NODE_BIN" ] || return 1
    local -a args=()
    while IFS= read -r -d '' arg; do args+=("$arg"); done < "/proc/$pid/cmdline"
    [ "${#args[@]}" = 2 ] && [ "${args[0]}" = "$NODE_BIN" ] && [ "${args[1]}" = "$SUPERVISOR_JS" ] || return 1
    tr '\0' '\n' < "/proc/$pid/environ" | grep -Fxq "CB_DATA_DIR=$DATA_DIR"
}
