/* GitHub Pages 数据读取加速（gh-proxy.com 镜像）
 *
 * 页面部署在 *.github.io 时，数据文件（players.json、voxel/data/*、atlas.png 等）改由
 *   https://gh-proxy.com/https://raw.githubusercontent.com/<owner>/<repo>/<branch>/<path>
 * 读取；镜像失败时自动回退到同目录直连，不影响本地预览（localhost 不走镜像）。
 *
 * 仓库与分支自动识别：
 *   - 用户页 https://user.github.io/            -> owner=user, repo=user.github.io
 *   - 项目页 https://user.github.io/repo/...    -> owner=user, repo=repo
 *   - 分支依次尝试 HEAD（默认分支）、main、master、gh-pages，仓库路径尝试根目录与 docs/，
 *     成功后记住结果，后续请求不再探测。
 * 自定义域名 / 需要手动指定时，可在加载本文件前设置：
 *   window.GH_MIRROR_OVERRIDE = { owner: 'user', repo: 'repo', prefix: '/' };
 */
(function (global) {
  'use strict';

  var PROXY_BASE = 'https://gh-proxy.com/';
  var RAW_BASE = 'https://raw.githubusercontent.com/';
  var BRANCHES = ['HEAD', 'main', 'master', 'gh-pages'];
  var PATH_PREFIXES = ['', 'docs/'];
  var CACHE_KEY = 'gh_mirror_route_v1';
  var TIMEOUT_MS = 15000;

  function detectRepo() {
    var ov = global.GH_MIRROR_OVERRIDE;
    if (ov && ov.owner && ov.repo) {
      return { owner: String(ov.owner), repo: String(ov.repo), prefix: ov.prefix != null ? String(ov.prefix) : '/' };
    }
    var host = (global.location && global.location.hostname || '').toLowerCase();
    var m = /^(.+)\.github\.io$/.exec(host);
    if (!m) return null;
    var owner = m[1];
    var path = global.location.pathname || '/';
    var segs = path.split('/').filter(Boolean);
    if (!segs.length) return { owner: owner, repo: host, prefix: '/' };
    return { owner: owner, repo: decodeURIComponent(segs[0]), prefix: '/' + segs[0] + '/' };
  }

  var repo = detectRepo();
  var enabled = !!repo;
  var state = { branch: null, prefix: null };

  // 读取上次成功探测到的分支 / 目录
  if (enabled) {
    try {
      var saved = JSON.parse(global.sessionStorage.getItem(CACHE_KEY) || 'null');
      if (saved && saved.owner === repo.owner && saved.repo === repo.repo && saved.branch) {
        state.branch = saved.branch;
        state.prefix = saved.prefix != null ? saved.prefix : '';
      }
    } catch (e) { /* 忽略 */ }
  }

  function encodePath(p) {
    return p.split('/').map(function (seg) { return encodeURIComponent(seg); }).join('/');
  }

  // 把页面里的相对地址（./players.json、data/maps/2026-01.bin.gz）换算成仓库内路径
  function repoPath(rel) {
    if (!repo) return null;
    var abs;
    try { abs = new URL(rel, global.location.href); } catch (e) { return null; }
    if (abs.origin !== global.location.origin) return null;
    var p = abs.pathname;
    var pre = repo.prefix;
    if (p.indexOf(pre) === 0) {
      p = p.slice(pre.length);
    } else if (pre.length > 1 && p === pre.slice(0, -1)) {
      p = '';
    } else {
      return null;
    }
    try { p = p.split('/').map(decodeURIComponent).join('/'); } catch (e) { /* 保留原样 */ }
    return p.replace(/^\/+/, '');
  }

  function buildCandidates(rel) {
    var rp = repoPath(rel);
    if (rp == null) return [];
    var owner = encodeURIComponent(repo.owner), name = encodeURIComponent(repo.repo);
    var branches = state.branch ? [state.branch] : BRANCHES;
    var prefixes = state.prefix != null ? [state.prefix] : PATH_PREFIXES;
    var out = [];
    branches.forEach(function (br) {
      prefixes.forEach(function (pre) {
        out.push({
          branch: br,
          prefix: pre,
          url: PROXY_BASE + RAW_BASE + owner + '/' + name + '/' + br + '/' + encodePath(pre + rp)
        });
      });
    });
    return out;
  }

  function timedFetch(url, opts, ms) {
    if (typeof AbortController === 'undefined') return fetch(url, opts);
    var ctrl = new AbortController();
    var merged = {};
    if (opts) for (var k in opts) merged[k] = opts[k];
    merged.signal = ctrl.signal;
    var timer = setTimeout(function () { ctrl.abort(); }, ms);
    return fetch(url, merged).then(function (res) {
      clearTimeout(timer);
      return res;
    }, function (err) {
      clearTimeout(timer);
      throw err;
    });
  }

  function mirrorFetch(rel, opts) {
    if (!enabled) return fetch(rel, opts);
    var cands = buildCandidates(rel);
    if (!cands.length) return fetch(rel, opts);
    var i = 0;
    function next() {
      if (i >= cands.length) return fetch(rel, opts); // 镜像全部失败 -> 同目录直连回退
      var c = cands[i++];
      return timedFetch(c.url, opts, TIMEOUT_MS).then(function (res) {
        if (res && res.ok) {
          state.branch = c.branch;
          state.prefix = c.prefix;
          try {
            global.sessionStorage.setItem(CACHE_KEY, JSON.stringify({
              owner: repo.owner, repo: repo.repo, branch: c.branch, prefix: c.prefix
            }));
          } catch (e) { /* 忽略 */ }
          return res;
        }
        try {
          if (res && res.body && res.body.cancel) {
            var p = res.body.cancel();
            if (p && p.catch) p.catch(function () {});
          }
        } catch (e) { /* 忽略 */ }
        return next();
      }, function () {
        return next();
      });
    }
    return next();
  }

  function loadImage(rel) {
    return mirrorFetch(rel).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.blob();
    }).then(function (blob) {
      return new Promise(function (resolve, reject) {
        var url = URL.createObjectURL(blob);
        var img = new Image();
        img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
        img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('图片解码失败')); };
        img.src = url;
      });
    });
  }

  global.GitHubMirror = {
    enabled: enabled,
    proxy: PROXY_BASE,
    fetch: mirrorFetch,
    loadImage: loadImage,
    info: function () {
      return {
        enabled: enabled,
        owner: repo ? repo.owner : null,
        repo: repo ? repo.repo : null,
        pagePrefix: repo ? repo.prefix : null,
        branch: state.branch,
        pathPrefix: state.prefix
      };
    },
    _repoPath: repoPath,
    _candidates: buildCandidates
  };
})(window);
