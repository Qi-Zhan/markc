# @region: online_softmax
def online_softmax(xs: list[float]) -> list[float]:
    # @region: pass1
    m = float("-inf")
    denom = 0.0
    for x in xs:
        m_new = max(m, x)
        denom = denom * exp(m - m_new) + exp(x - m_new)
        m = m_new
    # @endregion: pass1

    # @region: pass2
    return [exp(x - m) / denom for x in xs]
    # @endregion: pass2
# @endregion: online_softmax
