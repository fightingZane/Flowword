using System.Runtime.InteropServices;

namespace FlowWord.Core;

// ScreenShot 是一块显示器的冻结画面：BGRA 像素（自上而下）、物理像素尺寸与该显示器在桌面上的位置
internal sealed record ScreenShot(byte[] Pixels, int Width, int Height, Win32.RECT Bounds, double Scale)
{
    // Crop 裁出 x、y、width、height（物理像素）范围的像素
    public (byte[] Pixels, int Width, int Height) Crop(int x, int y, int width, int height)
    {
        x = Math.Clamp(x, 0, Width - 1); y = Math.Clamp(y, 0, Height - 1);
        width = Math.Clamp(width, 1, Width - x); height = Math.Clamp(height, 1, Height - y);
        var output = new byte[width * height * 4];
        for (var row = 0; row < height; row++) Buffer.BlockCopy(Pixels, ((y + row) * Width + x) * 4, output, row * width * 4, width * 4);
        return (output, width, height);
    }
}

// ScreenCapture 用 GDI 直接复制显示器画面，一块 2K 屏约 20–40ms，不需要任何系统授权弹窗
internal static class ScreenCapture
{
    // CaptureMonitor 复制 bounds 指定的显示器区域（物理像素），scale 为该屏缩放比例
    public static ScreenShot CaptureMonitor(Win32.RECT bounds, double scale) => Capture(bounds, scale);

    // Capture 复制屏幕上任意矩形 bounds（物理像素），例如鼠标附近的一小块用于悬停取词
    public static ScreenShot Capture(Win32.RECT bounds, double scale)
    {
        int width = bounds.Width, height = bounds.Height;
        var screen = Win32.GetDC(IntPtr.Zero);
        var memory = Win32.CreateCompatibleDC(screen);
        var bitmap = Win32.CreateCompatibleBitmap(screen, width, height);
        var old = Win32.SelectObject(memory, bitmap);
        try
        {
            Win32.BitBlt(memory, 0, 0, width, height, screen, bounds.Left, bounds.Top, Win32.SRCCOPY | Win32.CAPTUREBLT);
            var info = new Win32.BITMAPINFOHEADER { biSize = Marshal.SizeOf<Win32.BITMAPINFOHEADER>(), biWidth = width, biHeight = -height, biPlanes = 1, biBitCount = 32 };
            var pixels = new byte[width * height * 4];
            Win32.SelectObject(memory, old);
            Win32.GetDIBits(memory, bitmap, 0, (uint)height, pixels, ref info, 0);
            for (var i = 3; i < pixels.Length; i += 4) pixels[i] = 255;   // GDI 不写透明度，补成不透明
            return new ScreenShot(pixels, width, height, bounds, scale);
        }
        finally
        {
            Win32.DeleteObject(bitmap); Win32.DeleteDC(memory); Win32.ReleaseDC(IntPtr.Zero, screen);
        }
    }
}
