# arXiv 助手

输入论文编号，得到一张"定理地图"：所有定理、对应的证明，以及谁引用了谁。

```bash
python3 arxiv_helper.py 1705.07809 --open
```

只需要 Python 3.9+，没有其他依赖。源码缓存在 `~/.cache/arxiv-helper`；查看结果时需要联网加载 MathJax。

运行测试：

```bash
python3 -m unittest
```

## 已知限制

- 只有 PDF、没交 LaTeX 源码的论文不支持。
- 引用关系只来自 `\ref` 一类的命令。作者写"由上面的引理可知"就识别不到；被引用也不等于逻辑上必需。
- 显示的是作者的 label，不是 PDF 里的定理编号。
- 没有定理环境的论文（例如 Attention Is All You Need）会得到空结果。
