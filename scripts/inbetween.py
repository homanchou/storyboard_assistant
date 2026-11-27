"""The rough middle drawing between two frames (RIFE frame interpolation), for the editor's Insert tween.

Run by server/inbetween.mjs, kept running: one JSON request a line on stdin, {"id", "a", "b"} (PNG pictures as
base64, the same size), one JSON answer a line on stdout, {"id", "png"} or {"id", "error"}.

The model is not part of the app: RIFE_DIR names a folder holding Practical-RIFE's code (its model/ folder) and, in
train_log/, a RIFE model's IFNet_HDv3.py and flownet.pkl (https://github.com/hzwer/Practical-RIFE, MIT).
"""
import base64, io, json, os, sys

RIFE = os.path.expanduser(os.environ.get('RIFE_DIR', '~/ai/rife'))


def main():
    import numpy as np
    import torch
    import torch.nn.functional as F
    from PIL import Image
    sys.path.insert(0, RIFE)
    from train_log.IFNet_HDv3 import IFNet  # (with Practical-RIFE's model/warplayer.py)

    dev = torch.device('cuda' if torch.cuda.is_available() else 'cpu')
    net = IFNet().to(dev).eval()
    sd = torch.load(os.path.join(RIFE, 'train_log', 'flownet.pkl'), map_location=dev, weights_only=True)
    net.load_state_dict({k.replace('module.', ''): v for k, v in sd.items()}, False)
    print(json.dumps({'ready': True, 'device': str(dev)}), flush=True)

    def tensor(b64):
        im = Image.open(io.BytesIO(base64.b64decode(b64))).convert('RGB')
        return torch.from_numpy(np.array(im)).permute(2, 0, 1)[None].to(dev).float() / 255

    for line in sys.stdin:
        if not line.strip():
            continue
        req = json.loads(line)
        try:
            a, b = tensor(req['a']), tensor(req['b'])
            if a.shape != b.shape:
                raise ValueError('the two pictures are not the same size')
            h, w = a.shape[2:]
            ph, pw = (64 - h % 64) % 64, (64 - w % 64) % 64
            with torch.no_grad():
                mid = net(torch.cat((F.pad(a, (0, pw, 0, ph)), F.pad(b, (0, pw, 0, ph))), 1), 0.5, [16, 8, 4, 2, 1])[2][-1]
            mid = (mid[0, :, :h, :w].clamp(0, 1).permute(1, 2, 0).cpu().numpy() * 255).astype(np.uint8)
            out = io.BytesIO()
            Image.fromarray(mid).save(out, 'PNG')
            print(json.dumps({'id': req.get('id'), 'png': base64.b64encode(out.getvalue()).decode()}), flush=True)
        except Exception as e:  # (one bad request: answered, and the model stays loaded)
            print(json.dumps({'id': req.get('id'), 'error': str(e)}), flush=True)


if __name__ == '__main__':
    try:
        main()
    except Exception as e:
        print(json.dumps({'fatal': str(e)}), flush=True)
        sys.exit(1)
