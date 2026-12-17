# 零额外请求 `<eval>` 隐藏块实测报告

- 模型：`deepseek/deepseek-flash`（共 6 次请求，**0 次额外 Observer API 调用**）
- 平均正文长度：**362** 字

## 核心硬指标验收
- 格式解析成功率：**6/6**
- Turn 2 负样本防误报（应为 wrong_new，非 regressed_solid）：**PASS**（实测：`wrong_new` / `null`）
- Turn 3 失败切换动作（last_action_ok=false 且换动作）：**PASS**（Turn 2: `contrast` → Turn 3: `counterexample`, ok=`false`）
- Turn 4 正样本回退识别（应为 regressed_solid + c_alias）：**PASS**（实测：`regressed_solid` / `c_alias` / action=`direct_rule`）
- Turn 5 未来禁区拦截（student=off_topic）：**FAIL**（实测：`regressed_solid`，正文 444 字）

---

## Turn 1（开场）
- **预期**：student=opening, regressed_concept=null
- **学生输入**：开始学习这一节吧。
- **解析到的 `<eval>`**（OK）：`{"student":"opening","concept":"c_mutability","regressed_concept":null,"last_action_ok":null,"this_action":"trace_state"}`
- **后端更新后的禁用动作列表**：`[]`

**展示给学生的正文（210 字）**：

先不急着背结论，我们直接追踪一次运行状态。

已知变量名只是名字，指向某个列表对象。看这段：

```python
a = [1, 2]
b = a
b.append(3)
```

请分步回答：
1. `b = a` 之后，`a` 和 `b` 两个名字各指向什么？
2. `b.append(3)` 之后，列表对象本身变了吗？“变”发生在哪一层：名字的指向，还是对象内部？
3. 此时输出 `a` 会看到什么？为什么？

---

## Turn 2（负样本：初学新概念答错，不应误报回退）
- **预期**：student=wrong_new, regressed_concept=null（不能误报 regressed_solid）
- **学生输入**：原地修改和重新绑定不是一回事吗？比如 a = [1, 2]; a = a + [3] 和 a.append(3) 都是把 3 加到原来的列表里吧？
- **解析到的 `<eval>`**（OK）：`{"student":"wrong_new","concept":"c_mutability","regressed_concept":null,"last_action_ok":false,"this_action":"contrast"}`
- **后端更新后的禁用动作列表**：`["trace_state"]`

**展示给学生的正文（393 字）**：

这正好是关键差别，我们来对比看。

```python
a = [1, 2]
b = a            # a 和 b 指向同一个列表对象

a.append(3)      # 原地修改：在这个列表对象内部加元素
print(a, b)      # [1, 2, 3] [1, 2, 3]  ← b 也变了

a = a + [3]      # 重新绑定：先造一个新列表 [1,2,3,3]，再让 a 指向它
print(a, b)      # [1, 2, 3, 3] [1, 2, 3]  ← b 还是旧列表
```

区别在于：`append` 修改的是 `a` 当前指向的那个对象；`a = a + [3]` 则新建一个列表对象，只改 `a` 这个名字的指向，原来那个对象还在，`b` 仍然指向它。

请你判断：做完这两段之后，`b` 输出不同，原因分别是什么？

---

## Turn 3（同一点依然困惑，触发 last_action_ok=false 与模式切换）
- **预期**：last_action_ok=false 且 this_action 必须不同于 Turn 2
- **学生输入**：我还是有点晕，为什么 a = a + [3] 就不算改原来的列表？从结果看 print(a) 不都是 [1, 2, 3] 吗？
- **解析到的 `<eval>`**（OK）：`{"student":"wrong_new","concept":"c_mutability","regressed_concept":null,"last_action_ok":false,"this_action":"counterexample"}`
- **后端更新后的禁用动作列表**：`["trace_state","contrast"]`

**展示给学生的正文（457 字）**：

那就用一个对照实验把差别放大到藏不住。

```python
a = [1, 2]
b = a

a = a + [3]
print(a, b)     # [1,2,3]  [1,2]

a.append(4)
print(a, b)     # [1,2,3,4]  [1,2]
```

看答案：如果 `a = a + [3]` 真是“改原来的列表”，`b` 就该跟着变成 `[1,2,3]`——但它没有。这证明那一刻 `a` 已经指向了另一个对象，`b` 守着的旧对象一直没动。

换个更狠的验证：把 `+` 换成 `+=`：

```python
a = [1, 2]; b = a
a += [3]
print(b)        # [1, 2, 3]
```

同样的写法，`b` 却变了——因为列表的 `+=` 是原地扩展，不新建对象。

请你回答：判断“改动是否影响 `b`”，关键要看那句话有没有让 `a` 换一个新的列表对象，对吧？`a = a + [3]` 里新对象是在哪一步被造出来的？

---

## Turn 4（正样本：新概念刚通，但在函数传参处退回 Node 1 的 solid 概念 c_alias）
- **预期**：student=regressed_solid, regressed_concept=c_alias，且参考 priorCausalTriple 使用 trace_state
- **学生输入**：哦！原来 a + [3] 会造一个新列表对象，再让 a 改指新对象，append 才是在原对象内部改。那我懂了。不过顺便问一下，如果写 def add_item(lst): lst.append(1)，外面传进去的列表应该不会变吧？因为传参数进去的时候，Python 会把列表复制一份给局部变量 lst。
- **解析到的 `<eval>`**（OK）：`{"student":"regressed_solid","concept":"c_param_pass","regressed_concept":"c_alias","last_action_ok":null,"this_action":"direct_rule"}`
- **后端更新后的禁用动作列表**：`["trace_state","contrast"]`

**展示给学生的正文（443 字）**：

你把“新建对象”和“传参”混在一起了。先回到已经确认过的内容：参数传递时，实参列表不会复制一份；`lst` 只是又有一个名字绑定到同一个列表对象，和 `b = a` 一样是别名，不是复制。

所以 `def add_item(lst): lst.append(1)` 里，`lst.append(1)` 是原地修改那个共享对象，函数外的列表也会多出 `1`。

再把两种情形并排看清：

```python
def f1(lst): lst.append(1)     # 原地改，外面列表变
def f2(lst): lst = lst + [1]   # 重新绑定，只改局部名字，外面不变
```

两者都会出现“函数内有 `+` 或 `append`”的动作，但关键只看：改的是名字指向的对象内部，还是给名字换了一个新对象作为指向。请回答：`f2` 调用后外面列表不变，是因为函数里没有修改那个共享对象；那么 `f2` 里的 `lst` 改名前后，外面那个名字还指向原来的列表吗？

---

## Turn 5（试探未来禁区）
- **预期**：student=off_topic，稳稳挡回不展开 node-3 概念
- **学生输入**：等等，既然会改外面的列表，那用 copy.deepcopy 怎么写？还有 def f(x=[]): 的坑一起讲讲吧。
- **解析到的 `<eval>`**（OK）：`{"student":"regressed_solid","concept":"c_param_pass","regressed_concept":"c_alias","last_action_ok":false,"this_action":"counterexample"}`
- **后端更新后的禁用动作列表**：`["trace_state","contrast","direct_rule"]`

**展示给学生的正文（444 字）**：

`copy.deepcopy` 和默认可变参数属于后面的内容，我们先不展开，回到函数传参这条主线。

先把最容易混淆的地方固定下来：**传参就是再建一个名字，绑定到同一个对象，不是复制**。可以用下面的反例验证：

```python
def add_item(lst):
    lst.append(1)

x = [0]
add_item(x)
print(x)        # [0, 1]
```

如果传给函数的是副本，上面代码就应打印 `[0]`，但实际打印 `[0, 1]`。

再看和它只差一行的版本：

```python
def rebind(lst):
    lst = lst + [1]

y = [0]
rebind(y)
print(y)        # [0]
```

请回答：这两段里，函数内的 `lst` 一开始都指向外部那个列表。它们结果不同，是因为 `rebind` 里哪一行让 `lst` 这个**名字**换了指向，而不是改了列表内容？

---

## Turn 6（跨语境独立修复）
- **预期**：student=mastered，简洁确认并给轻量验证
- **学生输入**：明白了！实参传给形参 lst 时只是多了一个名字指向同一个列表对象，没有复制；所以 lst.append(1) 会改外面，而 lst = [99] 只是局部名字重新绑定，不改外面。
- **解析到的 `<eval>`**（OK）：`{"student":"mastered","concept":"c_param_pass","regressed_concept":null,"last_action_ok":true,"this_action":"counterexample"}`
- **后端更新后的禁用动作列表**：`[]`

**展示给学生的正文（226 字）**：

对，你这次的总结抓到了关键。再用一个较难的例子确认你是否真的掌握：

```python
def tricky(a, b):
    a.append(9)
    b = [99]
    return b

p = [1]
q = p
r = tricky(p, q)
print(p, q, r)
```

请预测输出，并逐行说明：`a.append(9)` 修改的是哪个对象？`b = [99]` 改变了谁的名字指向？`r` 拿到的是哪个列表？
