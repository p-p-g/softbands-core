import matplotlib.pyplot as plt

# def find_d(x, l, c, a):
#     ll = 0
#     rr = c
#     i = 0
#     while (True):
#         mid = (rr + ll)/2
#         if (c-mid)*x < l*(a-mid*x):
#             ll = mid
#         else:
#             rr = mid
#         i+=1
#         if (i == 100):
#             break
#     return ll

def draw(arr, name):
    x1, y1 = zip(*arr)
    plt.plot(x1, y1, '-', label=name)


l0 = 1.8
c0 = 5
a0 = 1.1
x0 = 0.9


l = l0
c = c0
a = a0
x = x0



eps = 0.001
steps = 0



a_vs = []
c_vs = []
cv_vs = []


while (x > 0):
    if (c*x < l*a):
        p = (l*a - c*x)
        d = (l*a - c*x)/(x*(l-1))
        c_sold = d
        debt_bought = c_sold * x

        c-=c_sold
        a-=debt_bought
        steps+=1
        if (steps > 200): break

    a_vs.append((x,a))
    c_vs.append((x,c))
    cv_vs.append((x, c*x))

    x-=eps

# x1 = (l*a0)/c0
# for (el) in c_vs:
#     d = el[1] - (l*a0)/(x1**2) * el[0]
#     print(d)

draw(a_vs, "a_vs")
draw(c_vs, "c_vs")
draw(cv_vs, "cv_vs")
plt.legend()
plt.show()
