package com.arproject.arscanner

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.text.TextPaint
import android.text.TextUtils
import android.util.AttributeSet
import android.view.View
import kotlin.math.max
import kotlin.math.min

/**
 * AR overlay inspired by the ARManager concept: each tracked barcode gets a
 * table-style popup whose template is chosen by how large the barcode appears
 * on screen (small -> compact, large -> detailed).
 */
class AROverlayView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
    defStyleAttr: Int = 0
) : View(context, attrs, defStyleAttr) {

    data class Detection(
        val box: RectF,
        val value: String,
        val formatName: String,
        val valueType: String
    )

    private data class Cell(val label: String, val value: String)

    private var detections: List<Detection> = emptyList()

    private val density = resources.displayMetrics.density
    private fun dp(v: Float) = v * density

    private val boxPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = dp(2.5f)
        color = Color.parseColor("#00E5A0")
    }
    private val dotPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#00E5A0")
    }
    private val cardPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.argb(242, 255, 255, 255)
    }
    private val cardBorderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = dp(1f)
        color = Color.parseColor("#D1D5DB")
    }
    private val headerPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#0B7A3B")
    }
    private val dividerPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.argb(34, 0, 0, 0)
        strokeWidth = dp(1f)
    }
    private val connectorPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#00E5A0")
        strokeWidth = dp(2f)
        style = Paint.Style.STROKE
    }

    private val headerText = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.WHITE
        textSize = dp(13f)
        isFakeBoldText = true
    }
    private val labelText = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#6B7280")
        textSize = dp(9.5f)
    }
    private val valueText = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#111827")
        textSize = dp(12f)
        isFakeBoldText = true
    }

    fun setDetections(list: List<Detection>) {
        detections = list.take(6)
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        if (width == 0 || height == 0) return
        for (d in detections) drawOne(canvas, d)
    }

    private fun templateFor(areaFraction: Float): IntArray = when {
        areaFraction < 0.015f -> intArrayOf(1)
        areaFraction < 0.05f -> intArrayOf(1, 2)
        else -> intArrayOf(1, 2, 1)
    }

    private fun bodyCells(d: Detection): List<Cell> = listOf(
        Cell("Format", d.formatName),
        Cell("Length", d.value.length.toString()),
        Cell("Type", d.valueType)
    )

    private fun drawOne(canvas: Canvas, d: Detection) {
        val box = RectF(d.box)
        if (box.width() <= 0f || box.height() <= 0f) return

        val areaFraction =
            (box.width() * box.height()) / (width.toFloat() * height.toFloat())
        val cellsPerRow = templateFor(areaFraction)
        val bodyCount = cellsPerRow.drop(1).sum()
        val body = bodyCells(d).take(bodyCount)

        canvas.drawRect(box, boxPaint)

        val pad = dp(8f)
        val headerH = dp(24f)
        val rowH = dp(30f)
        val bodyRows = cellsPerRow.size - 1
        val cardW = min(
            dp(
                when (cellsPerRow.size) {
                    1 -> 132f
                    2 -> 190f
                    else -> 236f
                }
            ),
            width - dp(16f)
        )
        val cardH = headerH + bodyRows * rowH + dp(4f)
        val gap = dp(14f)

        var top = box.top - gap - cardH
        var above = true
        if (top < dp(6f)) {
            top = box.bottom + gap
            above = false
        }
        top = top.coerceIn(dp(6f), max(dp(6f), height - cardH - dp(6f)))
        var left = box.centerX() - cardW / 2f
        left = left.coerceIn(dp(8f), max(dp(8f), width - cardW - dp(8f)))

        val card = RectF(left, top, left + cardW, top + cardH)

        val fromY = if (above) box.top else box.bottom
        val toY = if (above) card.bottom else card.top
        val cx = box.centerX().coerceIn(card.left + dp(10f), card.right - dp(10f))
        canvas.drawLine(box.centerX(), fromY, cx, toY, connectorPaint)
        canvas.drawCircle(box.centerX(), fromY, dp(3f), dotPaint)

        canvas.drawRoundRect(card, dp(10f), dp(10f), cardPaint)

        val clip = Path().apply {
            addRoundRect(card, dp(10f), dp(10f), Path.Direction.CW)
        }
        canvas.save()
        canvas.clipPath(clip)

        canvas.drawRect(card.left, card.top, card.right, card.top + headerH, headerPaint)

        val headerMaxW = cardW - 2 * pad
        val header = TextUtils.ellipsize(
            d.value, headerText, headerMaxW, TextUtils.TruncateAt.END
        )
        canvas.drawText(
            header, 0, header.length,
            card.left + pad,
            card.top + headerH / 2f - (headerText.ascent() + headerText.descent()) / 2f,
            headerText
        )

        var idx = 0
        var y = card.top + headerH
        for (r in 1 until cellsPerRow.size) {
            val n = cellsPerRow[r]
            val colW = cardW / n
            for (c in 0 until n) {
                val cell = body.getOrNull(idx)
                idx++
                if (cell == null) continue
                val x0 = card.left + c * colW
                if (c > 0) {
                    canvas.drawLine(x0, y, x0, y + rowH, dividerPaint)
                }
                val maxW = colW - 2 * dp(6f)
                val label = TextUtils.ellipsize(
                    cell.label, labelText, maxW, TextUtils.TruncateAt.END
                )
                val value = TextUtils.ellipsize(
                    cell.value, valueText, maxW, TextUtils.TruncateAt.END
                )
                canvas.drawText(label, 0, label.length, x0 + dp(6f), y + dp(11f), labelText)
                canvas.drawText(value, 0, value.length, x0 + dp(6f), y + dp(24f), valueText)
            }
            if (r < cellsPerRow.size - 1) {
                canvas.drawLine(card.left, y + rowH, card.right, y + rowH, dividerPaint)
            }
            y += rowH
        }

        canvas.restore()
        canvas.drawRoundRect(card, dp(10f), dp(10f), cardBorderPaint)
    }
}
