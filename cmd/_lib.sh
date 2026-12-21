#!/bin/bash
# 共用的路径与配置推导（不写死卷路径）。用法：. "$(dirname "$0")/_lib.sh"

cb_resolve_paths() {
    APP_NAME="${TRIM_APPNAME:-codebuddy}"
    APP_DIR="${TRIM_APPDEST:-/var/apps/${APP_NAME}/target}"

    # 兼容两种部署布局：node 在 ${APP_DIR}/node 或 ${APP_DIR}/target/node
    if [ -d "${APP_DIR}/node" ]; then
        REAL_APP_DIR="${APP_DIR}"
    elif [ -d "${APP_DIR}/target/node" ]; then
        REAL_APP_DIR="${APP_DIR}/target"
    else
        REAL_APP_DIR="${APP_DIR}"
    fi

    if [ -n "${TRIM_PKGVAR:-}" ]; then
        DATA_DIR="${TRIM_PKGVAR}"
    else
        DATA_DIR="/var/apps/${APP_NAME}/var"
    fi

    NODE_BIN="${REAL_APP_DIR}/node/bin/node"
    CB_BIN="${REAL_APP_DIR}/codebuddy/node_modules/@tencent-ai/codebuddy-code/bin/codebuddy"
    PROXY_JS="${REAL_APP_DIR}/gateway/proxy.js"
    CTL_JS="${REAL_APP_DIR}/gateway/ctl.js"
    # 必须落在 TRIM_APPDEST 下：网关固定转发到 /var/apps/<app>/target/app.sock
    SOCK="${APP_DIR}/app.sock"
    PID_FILE="${DATA_DIR}/proxy.pid"
    LOG="${DATA_DIR}/codebuddy-fnos.log"
    WIZARD_ENV="${DATA_DIR}/wizard.env"
    export APP_NAME APP_DIR REAL_APP_DIR DATA_DIR NODE_BIN CB_BIN PROXY_JS CTL_JS SOCK PID_FILE LOG WIZARD_ENV
}

cb_log() { echo "[$(date '+%F %T')] $*" >> "${LOG}" 2>&1; }

# 把向导值写入 wizard.env（经校验），没有向导环境变量时从文件读取；两者都没有则用默认值。
cb_load_settings() {
    local perm="${wizard_permission_mode:-}" days="${wizard_retention_days:-}"
    if [ -z "${perm}" ] && [ -f "${WIZARD_ENV}" ]; then
        perm="$(sed -n 's/^permission_mode=//p' "${WIZARD_ENV}" | head -n1)"
    fi
    if [ -z "${days}" ] && [ -f "${WIZARD_ENV}" ]; then
        days="$(sed -n 's/^retention_days=//p' "${WIZARD_ENV}" | head -n1)"
    fi
    case "${perm}" in
        auto|acceptEdits|default|bypassPermissions) ;;
        *) perm="auto" ;;
    esac
    case "${days}" in
        ''|*[!0-9]*) days="90" ;;
    esac
    [ "${#days}" -le 4 ] || days="90"
    CB_PERM="${perm}"
    CB_RETENTION_DAYS="${days}"
    mkdir -p "${DATA_DIR}" 2>/dev/null
    printf 'permission_mode=%s\nretention_days=%s\n' "${perm}" "${days}" > "${WIZARD_ENV}" 2>/dev/null || true
    export CB_PERM CB_RETENTION_DAYS
}

# 工作区：优先 data-share 的 workspace，其次数据目录下的 workspace
cb_resolve_workspace() {
    local p="" IFS=':'
    for p in ${TRIM_DATA_SHARE_PATHS:-}; do
        case "${p}" in
            */workspace) [ -d "${p}" ] && { WORKSPACE="${p}"; export WORKSPACE; return 0; } ;;
        esac
    done
    if [ -d "/var/apps/${APP_NAME}/share/workspace" ]; then
        WORKSPACE="/var/apps/${APP_NAME}/share/workspace"
    else
        WORKSPACE="${DATA_DIR}/workspace"
        mkdir -p "${WORKSPACE}" 2>/dev/null
    fi
    export WORKSPACE
}

# 用户在应用设置里授权的目录 -> --add-dir（只保留存在的目录）
cb_resolve_add_dirs() {
    local p="" out="" IFS=':'
    for p in ${TRIM_DATA_ACCESSIBLE_PATHS:-}; do
        [ -n "${p}" ] && [ -d "${p}" ] && out="${out:+${out}:}${p}"
    done
    CB_ADD_DIRS="${out}"
    export CB_ADD_DIRS
}

cb_pick_port() {
    local p
    for p in $(seq 18790 18830); do
        if ! (exec 3<>"/dev/tcp/127.0.0.1/${p}") 2>/dev/null; then
            CB_PORT="${p}"; export CB_PORT; return 0
        fi
    done
    return 1
}

cb_running() {
    [ -f "${PID_FILE}" ] && kill -0 "$(cat "${PID_FILE}" 2>/dev/null)" 2>/dev/null
}