"""Yer tutucu tradingview_screener modülü.

Gerçek paket PyPI'dan kaldırıldı (2026-12). borsapy, `import borsapy` sırasında
scanner modülü üzerinden bu paketi içe aktarıyor; uygulama TradingView tarama
özelliğini kullanmadığı için yalnız adların var olması yeterli. Kullanılırsa
açık bir hata verir.
"""

__all__ = ["Query", "col"]

_MESSAGE = (
    "tradingview-screener PyPI'dan kaldırıldı; bu projede yalnız yer tutucu var. "
    "borsapy'nin TradingView tarama (scanner) özelliği kullanılamaz."
)


class Query:  # noqa: D101 - yer tutucu
    def __init__(self, *args, **kwargs):
        raise NotImplementedError(_MESSAGE)


def col(*args, **kwargs):  # noqa: D103 - yer tutucu
    raise NotImplementedError(_MESSAGE)
