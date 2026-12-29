"""无需下载任何权重、样本或平台依赖。"""
import numpy as np
from ballot_availability import features, fit, predict, distribute

old = dict(day=1, alive=[1,2,3], gaps=[3], actual={"1":2, "2":None})
now = [(1,None), (2,"超时"), (3,"熔断")]
x = features(2,now,[old])
assert x[1,10] and x[2,8] and not x[2,10]
mapped = dict(day=1, alive=[5,4,6], gaps=[6], actual={"5":4,"4":None})
assert np.array_equal(features(2,[(5,None),(4,"超时"),(6,"熔断")],[mapped]),x)
for misdated in [2,3]:
    try:
        features(2,now,[dict(old,day=misdated)])
        raise AssertionError("误收本轮或更晚结算")
    except ValueError:
        pass
for reason in ["无权", "未知"]:
    try:
        fit(x,["target",reason,"missed"])
        raise AssertionError("未知票不得猜测")
    except ValueError:
        pass
z = np.vstack([x]*12)
weights=fit(z,["target","target","missed"]*10+["abstain","missed","target"]*2)
p=predict(x, weights)
assert p[2,1] > p[1,1]
assert p[1,0] > .1
assert np.allclose(p.sum(1),1)
assert np.allclose(distribute(np.eye(3),p)[:,-1],1-p[:,0])
assert np.allclose(distribute(np.eye(3),p).sum(1),1)
print("合成首投可用性验证通过。")
