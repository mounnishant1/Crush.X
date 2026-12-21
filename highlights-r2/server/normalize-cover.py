"""Trusted cover normalization: bytes in, sanitized JPEG out. No paths from clients."""
import io, sys, warnings
from PIL import Image, ImageOps, UnidentifiedImageError
MAX_INPUT=12*1024*1024
MAX_PIXELS=24_000_000
Image.MAX_IMAGE_PIXELS=MAX_PIXELS
warnings.simplefilter("error",Image.DecompressionBombWarning)
try:
    blob=sys.stdin.buffer.read(MAX_INPUT+1)
    if not 0<len(blob)<=MAX_INPUT:
        raise ValueError("invalid input size")
    with Image.open(io.BytesIO(blob)) as source:
        if source.format not in {"JPEG","PNG","WEBP"} or getattr(source,"n_frames",1)!=1:
            raise ValueError("unsupported cover")
        if not 0<source.width*source.height<=MAX_PIXELS:
            raise ValueError("image dimensions too large")
        source.load()
        image=ImageOps.exif_transpose(source).convert("RGBA")
        image.thumbnail((1280,1280),Image.Resampling.LANCZOS)
        output=Image.new("RGB",image.size,(255,255,255))
        output.paste(image,mask=image.getchannel("A"))
        dest=io.BytesIO()
        output.save(dest,format="JPEG",quality=88,optimize=True)
        result=dest.getvalue()
        if len(result)>2*1024*1024:
            raise ValueError("normalized cover too large")
        sys.stdout.buffer.write(result)
except (ValueError,OSError,UnidentifiedImageError,Image.DecompressionBombError,Image.DecompressionBombWarning):
    sys.exit(2)
