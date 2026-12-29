#!/bin/bash
# 共用的路径与配置推导（不写死卷路径）。用法：. "$(dirname "$0")/_lib.sh"

# 安装/应用设置向导可选的 npm 镜像源；默认腾讯云镜像。
CB_NPM_REGISTRY_DEFAULT="https://mirrors.cloud.tencent.com/npm/"
CB_NPM_REGISTRY_ALLOWED=(
    "https://mirrors.cloud.tencent.com/npm/"
    "https://registry.npmmirror.com/"
    "https://repo.huaweicloud.com/repository/npm/"
    "https://registry.npmjs.org/"
)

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
    # 兜底：内置 node 缺失时用 fnOS Node.js 运行时应用或系统 node（不改全局配置）
    if [ ! -x "${NODE_BIN}" ]; then
        local _cand
        for _cand in /var/apps/nodejs*/target/bin/node /var/apps/nodejs*/target/node/bin/node \
                     /usr/trim/bin/node /usr/local/bin/node /usr/bin/node; do
            [ -x "${_cand}" ] && { NODE_BIN="${_cand}"; break; }
        done
    fi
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

# 进程内 PATH 用的 Node 目录（内置优先；附加 fnOS Node.js 运行时应用的 npm/npx）
cb_collect_node_dirs() {
    NODE_DIRS="$(dirname "${NODE_BIN}")"
    local rt
    for rt in /var/apps/nodejs*/target/bin /var/apps/nodejs*/target/node/bin \
              /usr/local/bin /usr/bin /usr/trim/bin; do
        [ -x "${rt}/node" ] || continue
        case ":${NODE_DIRS}:" in
            *":${rt}:"*) ;;
            *) NODE_DIRS="${NODE_DIRS}:${rt}" ;;
        esac
    done
    export NODE_DIRS
}

# 应用私有 shim 目录：让 #!/usr/bin/env node、npx 等可用，不写 fnOS 全局配置
cb_ensure_node_shims() {
    local dir="${DATA_DIR}/bin" t
    NODE_SHIM_DIR=""
    mkdir -p "${dir}" 2>/dev/null || return 0
    ln -sf "${NODE_BIN}" "${dir}/node" 2>/dev/null || true
    for t in npm npx; do
        local found
        found="$(PATH="${NODE_DIRS}:${PATH:-/usr/local/bin:/usr/bin:/bin}" command -v "${t}" 2>/dev/null || true)"
        if [ -n "${found}" ]; then
            ln -sf "${found}" "${dir}/${t}" 2>/dev/null || true
        fi
    done
    NODE_SHIM_DIR="${dir}"
    export NODE_SHIM_DIR
}

# 把向导值写入 wizard.env（经校验），没有向导环境变量时从文件读取；两者都没有则用默认值。
cb_load_settings() {
    local perm="${wizard_permission_mode:-}" days="${wizard_retention_days:-}" registry="${wizard_npm_registry:-}"
    if [ -z "${perm}" ] && [ -f "${WIZARD_ENV}" ]; then
        perm="$(sed -n 's/^permission_mode=//p' "${WIZARD_ENV}" | head -n1)"
    fi
    if [ -z "${days}" ] && [ -f "${WIZARD_ENV}" ]; then
        days="$(sed -n 's/^retention_days=//p' "${WIZARD_ENV}" | head -n1)"
    fi
    if [ -z "${registry}" ] && [ -f "${WIZARD_ENV}" ]; then
        registry="$(sed -n 's/^npm_registry=//p' "${WIZARD_ENV}" | head -n1)"
    fi
    case "${perm}" in
        auto|acceptEdits|default|bypassPermissions) ;;
        *) perm="acceptEdits" ;;
    esac
    case "${days}" in
        ''|*[!0-9]*) days="90" ;;
    esac
    [ "${#days}" -le 4 ] || days="90"
    local allowed=""
    local item
    for item in "${CB_NPM_REGISTRY_ALLOWED[@]}"; do
        [ "${registry}" = "${item}" ] && { allowed=1; break; }
    done
    [ -n "${allowed}" ] || registry="${CB_NPM_REGISTRY_DEFAULT}"
    CB_PERM="${perm}"
    CB_RETENTION_DAYS="${days}"
    CB_NPM_REGISTRY="${registry}"
    mkdir -p "${DATA_DIR}" 2>/dev/null
    printf 'permission_mode=%s\nretention_days=%s\nnpm_registry=%s\n' "${perm}" "${days}" "${registry}" > "${WIZARD_ENV}" 2>/dev/null || true
    export CB_PERM CB_RETENTION_DAYS CB_NPM_REGISTRY
}

# 将 npm 镜像源写入应用私有 HOME 的 .npmrc，并导出到当前进程供子进程 npm/npx 使用。
cb_apply_npm_registry() {
    local reg="${CB_NPM_REGISTRY:-${CB_NPM_REGISTRY_DEFAULT}}"
    local home_dir="${DATA_DIR}/home"
    local rc="${home_dir}/.npmrc"
    local tmp="${rc}.tmp.$$"
    mkdir -p "${home_dir}" 2>/dev/null || true
    if [ -f "${rc}" ]; then
        grep -v '^[[:space:]]*registry[[:space:]]*=' "${rc}" > "${tmp}" 2>/dev/null || true
    else
        : > "${tmp}" 2>/dev/null || true
    fi
    printf 'registry=%s\n' "${reg}" >> "${tmp}" 2>/dev/null || true
    mv -f "${tmp}" "${rc}" 2>/dev/null || true
    chmod 644 "${rc}" 2>/dev/null || true
    export NPM_CONFIG_REGISTRY="${reg}"
    export npm_config_registry="${reg}"
    export CB_NPM_REGISTRY="${reg}"
}

# 工作区：优先取 data-share 声明的 codebuddy/workspace，其次由 codebuddy 共享根目录推导 workspace，
# 再其次 /var/apps/<app>/share/workspace，最后数据目录下的 workspace
cb_resolve_workspace() {
    local p="" root="" IFS=':'
    for p in ${TRIM_DATA_SHARE_PATHS:-}; do
        p="${p%/}"
        case "${p}" in
            */"${APP_NAME}"/workspace)
                [ -d "${p}" ] && { WORKSPACE="${p}"; export WORKSPACE; return 0; }
                ;;
            */"${APP_NAME}")
                [ -d "${p}" ] && [ -z "${root}" ] && root="${p}"
                ;;
        esac
    done
    if [ -n "${root}" ]; then
        WORKSPACE="${root}/workspace"
        mkdir -p "${WORKSPACE}" 2>/dev/null
        export WORKSPACE
        return 0
    fi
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