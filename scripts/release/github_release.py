"""只从本仓库验收完成的 main push 定位部署包，不信任 latest 或附件自报的校验值。"""
import json
import re
from urllib.request import Request, urlopen

from bundle import MAX_BYTES, SHA, digest, read_bundle, require

REPO = 'yuxilab404/tianyi-werewolf'
API = f'https://api.github.com/repos/{REPO}'
WEB = f'https://github.com/{REPO}'
WORKFLOW = '.github/workflows/ci.yml'


def download(url, *, binary=False):
    headers = {'User-Agent': 'tianyi-release/1'}
    if binary:
        headers['Accept'] = 'application/octet-stream'
    with urlopen(Request(url, headers=headers), timeout=15) as response:
        data = response.read(MAX_BYTES + 1)
        require(response.status == 200 and len(data) <= MAX_BYTES, '下载异常')
        return data


def api(path):
    return json.loads(download(API + path))


def latest():
    runs = api('/actions/workflows/ci.yml/runs?event=push&branch=main&status=success&per_page=10')
    run = max(runs['workflow_runs'], key=lambda item: item['run_number'])
    require(run['event'] == 'push' and run['head_branch'] == 'main' and run['path'] == WORKFLOW
            and run['status'] == 'completed' and run['conclusion'] == 'success'
            and run['repository']['full_name'] == run['head_repository']['full_name'] == REPO
            and SHA.fullmatch(run['head_sha']) and all(type(run[k]) is int and run[k] > 0
                                                      for k in ('run_number', 'id')), '运行来源不符')
    return dict(sha=run['head_sha'], number=run['run_number'], run=run['id'])


def verified_release(candidate):
    sha = candidate['sha']
    jobs = api(f"/actions/runs/{candidate['run']}/jobs?filter=latest&per_page=100")
    # 部分重跑可能保留较早 attempt 已成功的检查。只使用本次 run 的最新作业集合。
    checks = {job['name'] for job in jobs['jobs']
              if job['status'] == 'completed' and job['conclusion'] == 'success'
              and job['run_id'] == candidate['run'] and job['head_sha'] == sha}
    hashes = [name.removeprefix('release-') for name in checks if re.fullmatch('release-[a-f0-9]{64}', name)]
    require({'test', 'secrets', 'linux-probe'} <= checks and len(hashes) == 1, '缺少成功的验收或发布作业')
    expected = hashes[0]
    tag = 'main-' + sha
    ref = api('/git/ref/tags/' + tag)['object']
    require(ref['type'] == 'commit' and ref['sha'] == sha, '标签与验收提交不符')
    release = api('/releases/tags/' + tag)
    require(release['tag_name'] == tag and release['draft'] is False and release['prerelease'] is False
            and release['published_at'] and release['author']['login'] == 'github-actions[bot]', '非正式自动发布')
    filename = f'tianyi-{sha}-{expected}.tar'
    url = f'{WEB}/releases/download/{tag}/{filename}'
    asset, = [a for a in release['assets'] if a['name'] == filename]
    asset_id = asset.get('id')
    require(type(asset_id) is int and asset_id > 0, '附件编号无效')
    endpoint = f'{API}/releases/assets/{asset_id}'
    require(asset.get('url') == endpoint and asset['browser_download_url'] == url
            and asset['digest'] == 'sha256:' + expected and asset['state'] == 'uploaded'
            and type(asset['size']) is int and 0 < asset['size'] <= MAX_BYTES, '附件元数据不符')
    # 由固定仓库的附件 API 返回内容或重定向，最终字节仍须匹配主线作业。
    data = download(endpoint, binary=True)
    require(len(data) == asset['size'] and digest(data) == expected, '附件内容摘要不符')
    return {**candidate, 'digest': expected}, read_bundle(data, sha)
