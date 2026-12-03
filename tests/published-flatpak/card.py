"""A real, separately captured X11 window; no generated frames are injected into Latitude."""
import tkinter as tk
import time
w = tk.Tk()
w.title("Latitude QA moving card")
w.geometry("640x360+2280+160")
c = tk.Canvas(w, width=640, height=360, borderwidth=0, highlightthickness=0)
c.pack()
c.create_rectangle(0, 0, 320, 360, fill="#16b8bf", outline="")
c.create_rectangle(320, 0, 640, 360, fill="#df7742", outline="")
c.create_rectangle(0, 134, 640, 226, fill="#151925", outline="")
marker = c.create_rectangle(0, 150, 24, 210, fill="white", outline="")
start = time.monotonic()
def draw():
    x = 60 + (int((time.monotonic() - start) * 125) % 518)
    c.coords(marker, x, 150, x + 24, 210)
    w.after(30, draw)
draw()
w.mainloop()
